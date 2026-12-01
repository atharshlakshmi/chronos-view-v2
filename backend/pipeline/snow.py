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

The model doesn't return its picture exactly where the photo's pixels are (12-01: squashed
~4% and shifted ~5% of the height with a 2.07:1 input), so the look is first registered to
the photo: an affine fit of their edge maps (ECC), kept only when it fits and is small.
"""

from __future__ import annotations

from typing import Any

import cv2
import numpy as np

SNOW_VERSION = "snow-on-photo-v4"  # v2 registered; v3 up-facing only; v4 smooth sky
MAX_WIDTH = 4096
CAMERA_HEIGHT_M = 2.2  # the depth fit puts the ground here (pipeline/calibrate.py)
SKY_M = 600.0  # depth beyond this (metres) is sky; depth.png stores 650 m for sky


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


def snow_on_photo(
    photo: np.ndarray, look: np.ndarray, depth_m: np.ndarray | None = None
) -> tuple[np.ndarray, dict[str, Any]]:
    """The photo (H,W,3 uint8 RGB) with the look's snow and light; returns (rgb, stats)."""
    h, w = photo.shape[:2]
    if w > MAX_WIDTH:
        h, w = int(round(h * MAX_WIDTH / w)), MAX_WIDTH
        photo = cv2.resize(photo, (w, h), interpolation=cv2.INTER_AREA)
    look, reg = register(look, photo)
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

    sky = None
    if depth_m is not None:
        d = cv2.resize(depth_m.astype(np.float32), (w, h), interpolation=cv2.INTER_NEAREST)
        sky = _blur((d > SKY_M).astype(np.float32), 0.5 * px_per_deg)
        snow = snow * up_facing(depth_m, (w, h)) * (1 - sky)
        snow = np.maximum(snow, sky)

    guide = _lum(p)
    mask = np.clip(guided_filter(guide, snow.astype(np.float32), int(max(2, 1.5 * s_look)), 1e-3), 0, 1)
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
    out = graded * (1 - mask[..., None]) + lk_snow * mask[..., None]
    rgb = np.clip(out * 255 + 0.5, 0, 255).astype(np.uint8)
    stats = {
        "finish": SNOW_VERSION,
        "finishWidth": w,
        "snowCover": round(float(mask.mean()), 3),
        **reg,
    }
    return rgb, stats
