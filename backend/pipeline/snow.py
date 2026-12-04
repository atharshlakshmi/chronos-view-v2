"""Snow on the actual photo (12-01, owner: the snow must be on the photo and the city must
look the same as the original).

The hosted model sees the pano at under 512 px, so its picture is soft and repaints the
buildings. Here the photo stays the picture, at its own resolution:

  - Everywhere: the photo's own pixels, with the look's colours at a ~3° scale (the overcast
    grade: grey light, cooler, no sunny tint). Only colour moves; every edge is the photo's.
  - Where the model painted snow (bright, low saturation and clearly brighter than the photo
    there): the model's snow. The mask is made at the look's scale, then snapped to the
    photo's edges with a guided filter, so snow on a ledge stops at the ledge.
  - The sky (from depth when known, else the look's flat grey above the horizon): the look.
  - Holes the model leaves around objects near the camera (it draws them off and too big):
    filled with its nearby snow where the photo there looks like the street (`fill_holes`).

The model doesn't return its picture exactly where the photo's pixels are (12-01: squashed
~4% and shifted ~5% of the height with a 2.07:1 input), so the look is first registered to
the photo: an affine fit of their edge maps (ECC), kept only when it fits and is small.
"""

from __future__ import annotations

from typing import Any

import cv2
import numpy as np

SNOW_VERSION = "snow-on-photo-v5"  # v2 registered; v3 up-facing only; v4 smooth sky; v5 holes by objects filled
MAX_WIDTH = 4096
CAMERA_HEIGHT_M = 2.2  # the depth fit puts the ground here (pipeline/calibrate.py)
SKY_M = 600.0  # depth beyond this (metres) is sky; depth.png stores 650 m for sky
# Holes in the model's snow that are filled: wider than HOLE_MIN_DEG (tyre tracks are
# narrower) and smaller than HOLE_MAX_DEG across (cars, the rider and walls are larger).
HOLE_MIN_DEG = 0.8
HOLE_MAX_DEG = 9.0
OBJ_MIN_SHARE = 0.05  # a hole is "beside an object" when this much of it is not up-facing
OPP_FLOOR = np.array([0.03, 0.012, 0.012], np.float32)  # smallest spread per opponent axis


def _lum(x: np.ndarray) -> np.ndarray:
    return x @ np.array([0.2126, 0.7152, 0.0722], np.float32)


def _sat(x: np.ndarray) -> np.ndarray:
    hi, lo = x.max(axis=2), x.min(axis=2)
    return (hi - lo) / np.maximum(hi, 1e-3)


def _smooth(x: np.ndarray, a: float, b: float) -> np.ndarray:
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def _blur(x: np.ndarray, sigma: float) -> np.ndarray:
    """Gaussian blur that wraps around horizontally (the pano's seam)."""
    pad = int(3 * sigma) + 1
    padded = cv2.copyMakeBorder(x, 0, 0, pad, pad, cv2.BORDER_WRAP)
    out = cv2.GaussianBlur(padded, (0, 0), sigma, borderType=cv2.BORDER_REFLECT)
    return out[:, pad:-pad]


def guided_filter(guide: np.ndarray, src: np.ndarray, radius: int, eps: float) -> np.ndarray:
    """He et al.'s guided filter (grey guide): `src` smoothed but following `guide`'s edges."""
    k = (2 * radius + 1, 2 * radius + 1)
    box = lambda x: cv2.boxFilter(x, -1, k, borderType=cv2.BORDER_REFLECT)  # noqa: E731
    mean_i, mean_p = box(guide), box(src)
    var_i = box(guide * guide) - mean_i * mean_i
    cov_ip = box(guide * src) - mean_i * mean_p
    a = cov_ip / (var_i + eps)
    b = mean_p - a * mean_i
    return box(a) * guide + box(b)


def _edges(rgb: np.ndarray) -> np.ndarray:
    g = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255
    g = cv2.GaussianBlur(g, (0, 0), 2)
    m = cv2.magnitude(cv2.Sobel(g, cv2.CV_32F, 1, 0), cv2.Sobel(g, cv2.CV_32F, 0, 1))
    return m / (float(m.mean()) + 1e-6)


def register(look: np.ndarray, photo: np.ndarray) -> tuple[np.ndarray, dict[str, Any]]:
    """The look moved onto the photo (both RGB uint8; returned at the look's size)."""
    h, w = look.shape[:2]
    small = cv2.resize(photo, (w, h), interpolation=cv2.INTER_AREA)
    warp = np.eye(2, 3, dtype=np.float32)
    try:
        cc, warp = cv2.findTransformECC(
            _edges(small), _edges(look), warp, cv2.MOTION_AFFINE,
            (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 200, 1e-6), None, 5,
        )
    except cv2.error:
        return look, {"registered": False}
    a = warp[:, :2]
    small_change = (
        np.all(np.abs(np.diag(a) - 1) < 0.12)
        and abs(a[0, 1]) < 0.05 and abs(a[1, 0]) < 0.05
        and abs(warp[0, 2]) < 0.08 * w and abs(warp[1, 2]) < 0.12 * h
    )
    if cc < 0.2 or not small_change:
        return look, {"registered": False, "registerCc": round(float(cc), 3)}
    out = cv2.warpAffine(
        look, warp, (w, h), flags=cv2.INTER_CUBIC | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REPLICATE
    )
    return out, {
        "registered": True,
        "registerCc": round(float(cc), 3),
        "registerScaleY": round(float(a[1, 1]), 4),
        "registerShiftY": round(float(warp[1, 2]) / h, 4),
    }


def up_facing(depth_m: np.ndarray, size: tuple[int, int]) -> np.ndarray:
    """(H,W) 0..1 at `size` (w,h): how much each surface faces up (ground, roofs, ledges, car
    tops), from the pano's depth. Posts, walls and the sides of things are 0, so they stay
    the photo. The image frame is close to level; a few degrees of tilt don't matter here."""
    d = np.minimum(depth_m.astype(np.float32), 150.0)
    d = np.exp(cv2.GaussianBlur(np.log(np.maximum(d, 0.3)), (0, 0), 1.5))
    h, w = d.shape
    el = ((0.5 - (np.arange(h) + 0.5) / h) * np.pi)[:, None]
    az = (((np.arange(w) + 0.5) / w - 0.5) * 2 * np.pi)[None, :]
    pts = np.stack([np.cos(el) * np.sin(az) * d, np.sin(el) * d, np.cos(el) * np.cos(az) * d], axis=-1)
    du = np.roll(pts, -1, axis=1) - np.roll(pts, 1, axis=1)
    dv = np.gradient(pts, axis=0)
    n = np.cross(du, dv)
    n /= np.linalg.norm(n, axis=-1, keepdims=True) + 1e-9
    up = _smooth(np.abs(n[..., 1]), 0.65, 0.88)
    # Normals break down at depth edges (the street right at a bollard's foot): anything at
    # ground height (cameras ~2.2 m up; looser farther away, for tilt) counts as ground too.
    height = pts[..., 1] + CAMERA_HEIGHT_M
    ground = 1 - _smooth(np.abs(height), 0.25 + 0.03 * d, 0.45 + 0.04 * d)
    up = np.maximum(up, ground * (d < 40)).astype(np.float32)
    return cv2.resize(up, size, interpolation=cv2.INTER_LINEAR)


def _opponent(x: np.ndarray) -> np.ndarray:
    """Brightness and two colour axes (red-green, yellow-blue): a beige bollard and grey
    cobbles of the same brightness differ on the colour axes."""
    r, g, b = x[..., 0], x[..., 1], x[..., 2]
    return np.stack([(r + g + b) / 3, r - g, (r + g) / 2 - b], axis=-1)


def fill_holes(
    p: np.ndarray, mask: np.ndarray, up: np.ndarray, sky: np.ndarray, px_per_deg: float
) -> np.ndarray:
    """Snow (H,W 0..1) for the holes the model leaves around objects (12-01, owner: the bare
    street peeked through around a bollard).

    At 480 px the model draws a bollard or post a few degrees off and too big, so its "no
    snow here" blob is wider than the real object and the bare street showed around it.
    Each round hole in the snow that touches an object (something depth says doesn't face
    up) is compared with the photo's street just outside it: a pixel that looks like that
    street (distance in colour, scaled by the street's own spread) gets snow; the object,
    which looks different, stays the photo. Tyre tracks are left alone (thin, or on open
    ground away from objects), and so are big areas like cars and the rider.
    """
    h, w = mask.shape
    hole = ((mask < 0.8) & (sky < 0.5)).astype(np.uint8)  # the soft rim too
    # Ground only: below the horizon (a little margin for tilt). Above it, a grey post
    # against an overcast sky looks like "the street around it" and was erased.
    hole[: int(h * (0.5 + 2.0 / 180))] = 0
    obj = ((up < 0.5) & (sky < 0.5)).astype(np.uint8)
    k = max(3, int(round(HOLE_MIN_DEG * px_per_deg)) | 1)
    fat = cv2.morphologyEx(hole, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)))
    count, labels, st, _ = cv2.connectedComponentsWithStats(fat, connectivity=8)
    ring_px = max(2, int(round(1.0 * px_per_deg)))
    ring_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * ring_px + 1, 2 * ring_px + 1))
    max_area = (HOLE_MAX_DEG * px_per_deg) ** 2
    pb = _blur(p, 1.0)
    fill = np.zeros((h, w), np.float32)
    for i in range(1, count):
        x, y, bw, bh, area = st[i]
        if area > max_area or bw > w // 4:
            continue
        x0, y0 = max(0, x - 2 * ring_px), max(0, y - 2 * ring_px)
        x1, y1 = min(w, x + bw + 2 * ring_px), min(h, y + bh + 2 * ring_px)
        comp = (labels[y0:y1, x0:x1] == i).astype(np.uint8)
        # The hole itself (unopened), so its rim is filled too.
        comp = cv2.dilate(comp, ring_k) & hole[y0:y1, x0:x1] | comp
        if (comp & obj[y0:y1, x0:x1]).sum() < OBJ_MIN_SHARE * comp.sum():
            continue  # a rut or a patch on open ground: the model meant it
        around = (cv2.dilate(comp, ring_k) > 0) & (comp == 0)
        if (around & (sky[y0:y1, x0:x1] > 0.2)).any():
            continue  # touches the sky: not a hole in the street
        ring = around & (mask[y0:y1, x0:x1] > 0.5)
        if ring.sum() < 20:
            continue
        opp = _opponent(pb[y0:y1, x0:x1])
        sample = opp[ring]
        med = np.median(sample, axis=0)
        # Median and MAD: a white road line or a drain in the ring must not widen "street".
        scale = np.maximum(1.4826 * np.median(np.abs(sample - med), axis=0), OPP_FLOOR)
        d2 = (((opp - med) / scale) ** 2).sum(axis=-1)
        like = (1 - _smooth(d2, 9.0, 16.0)) * comp
        np.maximum(fill[y0:y1, x0:x1], like.astype(np.float32), out=fill[y0:y1, x0:x1])
    # Speckle off (single cobbles that happen to match the object), edges softened.
    fill = cv2.morphologyEx(fill, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    return cv2.GaussianBlur(fill, (0, 0), 1.0)


def snow_on_photo(
    photo: np.ndarray,
    look: np.ndarray,
    depth_m: np.ndarray | None = None,
    trusted: np.ndarray | None = None,
    align: bool = True,
) -> tuple[np.ndarray, dict[str, Any]]:
    """The photo (H,W,3 uint8 RGB) with the look's snow and light; returns (rgb, stats).

    `trusted` (any size, 0..1) marks where `look` is already a finished Snow look of this
    view (a borrowed look: neighbours' finished snow carried here through depth): on
    up-facing surfaces it is used as it is, so the same cobbles keep the same snow from
    pano to pano; facades still come from this photo. `align=False` skips the registration
    (a borrowed look is already in place)."""
    h, w = photo.shape[:2]
    if w > MAX_WIDTH:
        h, w = int(round(h * MAX_WIDTH / w)), MAX_WIDTH
        photo = cv2.resize(photo, (w, h), interpolation=cv2.INTER_AREA)
    look, reg = register(look, photo) if align else (look, {"registered": False})
    p = photo.astype(np.float32) / 255
    lk = cv2.resize(look, (w, h), interpolation=cv2.INTER_CUBIC).astype(np.float32) / 255
    lk = np.clip(lk, 0, 1)

    px_per_deg = w / 360
    # The look's own detail scale (~1024 px wide) and the grade's (~3°).
    s_look = max(1.0, 0.6 * w / look.shape[1])
    s_tone = 3.0 * px_per_deg
    lb, pb = _blur(lk, s_look), _blur(p, s_look)

    gain = (_blur(lk, s_tone) + 0.02) / (_blur(p, s_tone) + 0.02)
    graded = np.clip(p * np.clip(gain, 0.25, 4.0), 0, 1)

    lum_l, lum_p = _lum(lb), _lum(pb)
    snow = _smooth(lum_l, 0.5, 0.7) * _smooth(-_sat(lb), -0.3, -0.12) * _smooth(lum_l - lum_p, 0.06, 0.2)

    sky = up = None
    if depth_m is not None:
        d = cv2.resize(depth_m.astype(np.float32), (w, h), interpolation=cv2.INTER_NEAREST)
        sky = _blur((d > SKY_M).astype(np.float32), 0.5 * px_per_deg)
        up = up_facing(depth_m, (w, h))
        snow = snow * up * (1 - sky)
        snow = np.maximum(snow, sky)

    guide = _lum(p)
    radius = int(max(2, 1.5 * s_look))
    mask = np.clip(guided_filter(guide, snow.astype(np.float32), radius, 1e-3), 0, 1)
    fill = np.zeros_like(mask)
    if sky is not None and up is not None:
        fill = fill_holes(p, mask, up, sky, px_per_deg) * (1 - mask)
    if sky is not None:
        mask = np.maximum(mask, sky)  # the sky never shows the sunny photo
    # The model's snow comes back paper-white; real snow under an overcast sky is a little
    # below the brightest sky.
    lk_snow = lk * 0.93
    if sky is not None:
        # The sky's colour only (a blur over sky pixels): the model draws roofs and signs a
        # little off, and its detail there floated as blobs above the real skyline.
        s_sky = 4.0 * px_per_deg
        sky_col = _blur(lk * sky[..., None], s_sky) / (_blur(sky, s_sky)[..., None] + 1e-3)
        lk_snow = lk_snow * (1 - sky[..., None]) + np.clip(sky_col, 0, 1) * sky[..., None]
    # Snow colour from the model's snow nearby, for filled holes and, around them, wherever
    # the mask's soft edge reaches pixels the model did not paint as snow (there they are
    # its misplaced object: a brown smudge beside a bollard).
    s_fill = 2.0 * px_per_deg
    sure = (snow * mask).astype(np.float32)
    near_col = np.clip(_blur(lk_snow * sure[..., None], s_fill) / (_blur(sure, s_fill)[..., None] + 1e-3), 0, 1)
    # Only around filled holes: elsewhere a soft edge is a rut the model meant.
    r = max(1, int(round(1.5 * px_per_deg)))
    zone = cv2.dilate((fill > 0.1).astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1)))
    zone = cv2.GaussianBlur(zone.astype(np.float32), (0, 0), r / 3)[..., None]
    snowy = np.clip(snow, 0, 1)[..., None]
    lk_snow = lk_snow * (1 - zone) + (lk_snow * snowy + near_col * (1 - snowy)) * zone
    out = (
        graded * np.clip(1 - mask - fill, 0, 1)[..., None]
        + lk_snow * mask[..., None]
        + near_col * fill[..., None]
    )
    if trusted is not None and up is not None:
        t = cv2.resize(trusted.astype(np.float32), (w, h), interpolation=cv2.INTER_LINEAR)
        t = np.clip(t * up * (1 - (sky if sky is not None else 0)), 0, 1)[..., None]
        out = out * (1 - t) + lk * t
    rgb = np.clip(out * 255 + 0.5, 0, 255).astype(np.uint8)
    stats = {
        "finish": SNOW_VERSION,
        "finishWidth": w,
        "snowCover": round(float(mask.mean()), 3),
        "snowFilled": round(float(fill.mean()), 4),
        **reg,
    }
    return rgb, stats
