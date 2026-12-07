"""The street under the camera, without the person who took the photos (12-01).

Mapillary's panoramas here were taken by a cyclist with the camera above their head: the
rider, the bike and the handlebar fill the bottom of every panorama (rig.png marks them,
pipeline/rig.py). The viewer used to blur a fixed band straight down, which left the rider
visible whenever you looked down.

The neighbouring panoramas of the same capture run, ~3 m ahead and behind, saw the ground
under this rider from where they stood. Here:

1. Each neighbour is lined up first (Stage 4b, 12-06): its photo, carried onto the ground,
   is compared with this photo on the street around the rider (fine texture only), and its
   position (±2 m) and heading (±7.5°) are nudged to where they match best. GPS-only and
   even reconstructed positions were often a metre off, which pasted the wrong street (or
   the neighbour's own rider) under this one. A neighbour that can't be matched isn't used.
2. The rider: the rig detector's mask, plus whatever near straight down this photo shows
   but the lined-up neighbours saw as street (a helmet the detector missed, a car roof, a
   nadir the camera's software painted grey), in parts touching the rider or the nadir.
3. The rider's area of this panorama is given the depth of the ground, a plane at the
   camera's height (measured on this pano's own depth just outside the rider; ~2.2 m after
   calibration), since the rider's own depth is what hides it.
4. Each neighbour's photo is carried into this view onto that ground, wherever nothing
   nearer stood between the neighbour and the point (its depth there is not much shorter)
   and never from its own rider (its mask, and anything near its own straight down). Each
   pixel takes the neighbour that saw it from closest, matched to this photo's brightness
   and colour on a ring of ground just outside the rider, as a smooth gain spread inwards
   (a shadow on one side stays matched there), so the patch meets the photo without an edge.
5. What no neighbour saw is filled in from its surroundings, looking straight down: with
   LaMa (pipeline/lama.py, Stage 4c: cobbles and road lines carry on through the hole) when
   it's loaded, else OpenCV's Telea at half size (soft, but no person).
6. The patch is checked against the street around it, as seen looking down (check_patch):
   mostly inpainted, a different colour, things unlike that street (sky, a pasted car or
   rider) or a visible edge reject it; the rider's area is then filled from the street
   around it as in 5 (a fallback).

The result is a patch for the bottom of the panorama (rows from V0 down), RGBA with a soft
edge, laid over the photo by the viewer and by the backend before a look is made.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, NamedTuple

import cv2
import numpy as np

from backend.pipeline.consistency import Pose, _sample
from backend.pipeline.depth import SKY_M
from backend.pipeline.equirect import View, directions_to_uv, equirect_directions, equirect_to_view, sample_view
from backend.pipeline.lama import Inpainter

NADIR_VERSION = "nadir-v4"  # v3 (12-06): aligned neighbours, missed riders found, bad patches rejected; v4 (12-07): LaMa fill
V0 = 0.55  # the patch covers v = V0 (10° below the horizon) to the bottom
WIDTH, HEIGHT = 2048, 1024  # the full equirect the patch is cut from
CAMERA_HEIGHT_M = 2.2
# A measured height outside this band means the depth around the rider is off (seen: 4 m on
# uncalibrated panos, which put the neighbours' ground far too low); the default is safer.
PLAUSIBLE_HEIGHT_M = (1.2, 3.0)
MAX_SOURCE_M = 12.0  # neighbours this close see the ground under the rider (api MAX_NADIR_M)
GROW_PX = 6  # the rider mask is grown by this much (it hugs the outline)
FEATHER_PX = 4.0
# Stage 4b C (12-06): neighbours aligned on the ground around the rider, things the rig
# detector missed found where this photo disagrees with them, and a patch unlike the street
# around it rejected (the viewer then blurs, as without a patch).
ALIGN_W = 512  # equirect width the alignment runs at
ALIGN_DEG = (25.0, 60.0)  # ground ring used for alignment, degrees from straight down
ALIGN_COST_M, ALIGN_COST_DEG = 0.02, 0.003  # score given up per metre / degree moved
MIN_ALIGN = 0.25
ALIGN_CAP_DEG = 40.0  # the neighbour's own rider and its shadow are left out of the alignment  # correlation a neighbour needs on that ring to be used
NEIGHBOUR_CAP_DEG = 35.0  # a neighbour's own rider is somewhere within this of its straight down
OCCLUDER_DEG = 40.0  # how far from straight down the camera's carrier is looked for
OCCLUDER_DE = 28.0  # Lab distance from what every neighbour saw that counts as "not the street"
FLAT_TEX = 3.0  # luminance std below which a pixel is flat (a painted-out nadir)
MIN_RIDER_SHARE = 0.01
NADIR_DISC_DEG = 15.0  # filled around straight down when no rider was found
MAX_INPAINTED = 0.5
MAX_TINT = 18.0
MAX_UNLIKE = 0.2
MAX_BRIGHT = 0.05
MAX_SEAM = 2.0  # good patches score 1.0-1.5 (12-06, demo route and 24 panos off it)
CHECK_VIEW = View(0.0, -90.0, 120.0, 384)  # the gate looks straight down (camera frame)
FILL_VIEW = View(0.0, -90.0, 150.0, 768)  # holes are filled looking straight down


def band_rows(height: int = HEIGHT) -> int:
    return int(round(V0 * height))


def ground_depth(pose: Pose, width: int, height: int, camera_m: float = CAMERA_HEIGHT_M) -> np.ndarray:
    """Distance to a flat ground `camera_m` below the camera, per pixel (sky above)."""
    world = equirect_directions(width, height) @ pose.world_to_cam  # world frame: z up
    down = -world[..., 2]
    return np.where(down > 0.02, camera_m / np.maximum(down, 0.02), SKY_M).astype(np.float32)


def camera_height(depth: np.ndarray, pose: Pose, ring: np.ndarray) -> float:
    """The camera's height over the ground just outside the rider (median), else the default."""
    h, w = ring.shape
    world = equirect_directions(w, h) @ pose.world_to_cam
    heights = -world[..., 2] * depth
    ok = ring & (depth < 30) & (world[..., 2] < -0.2)
    if ok.sum() < 200:
        return CAMERA_HEIGHT_M
    h_m = float(np.median(heights[ok]))
    lo, hi = PLAUSIBLE_HEIGHT_M
    return h_m if lo <= h_m <= hi else CAMERA_HEIGHT_M


def _mask(rig: np.ndarray | None, width: int, height: int) -> np.ndarray:
    """The rider's area (bool) as the rig detector found it; the plain bottom of the pano
    without a mask. Grown by `_grow` where it's used."""
    if rig is None:
        v = (np.arange(height) + 0.5) / height
        return np.repeat((v > 0.8)[:, None], width, axis=1)
    return cv2.resize(rig.astype(np.uint8) * 255, (width, height), interpolation=cv2.INTER_NEAREST) > 127


class Neighbour(NamedTuple):
    """A panorama of the same capture run near this one, in the same world frame."""

    photo: np.ndarray
    depth: np.ndarray
    pose: Pose
    rig: np.ndarray | None


def clean_nadir(
    photo: np.ndarray,
    depth: np.ndarray,
    pose: Pose,
    rig: np.ndarray | None,
    neighbours: list[Neighbour] | list[tuple[np.ndarray, np.ndarray, Pose, np.ndarray | None]],
    inpaint: Inpainter | None = None,
) -> tuple[np.ndarray, dict[str, Any]]:
    """(patch RGBA uint8 of rows V0..1 at WIDTH, stats). `stats["rejected"]` says why the
    patch shouldn't be shown (check_patch); it is still returned for inspection. `inpaint`
    (LaMa) fills what no neighbour saw; without it, Telea."""
    w, h = WIDTH, HEIGHT
    img = cv2.resize(photo, (w, h), interpolation=cv2.INTER_AREA).astype(np.float32)
    seg = _mask(rig, w, h)
    own = cv2.resize(depth.astype(np.float32), (w, h), interpolation=cv2.INTER_NEAREST)
    cam_m = camera_height(own, pose, _ring(seg, h))
    near = [Neighbour(*n) for n in neighbours]
    # Stage 4b C: GPS-only and even reconstructed positions can be a metre off, which pasted
    # the wrong street (or the neighbour's own rider) under this one. Each neighbour is moved
    # to where its view of the ground around the rider matches this photo best; one that
    # can't be matched is left out.
    aligned, scores = [], []
    for n in near:
        moved, before, after = refine_pose(img, pose, seg, n, cam_m)
        scores.append({"before": round(before, 3), "after": round(after, 3),
                       "shiftM": round(float(np.linalg.norm(moved.position - n.pose.position)), 2)})
        if after >= MIN_ALIGN:
            aligned.append(n._replace(pose=moved))
    # Whatever is under the camera that the neighbours didn't see on the ground (a helmet the
    # rig detector missed, a car roof, a painted-out disc) is part of the hole too.
    extra = occluders(img, pose, seg, aligned, cam_m)
    hole = _grow(seg | extra)
    ring = _ring(hole, h)
    target = np.where(hole, ground_depth(pose, w, h, cam_m), own)

    best = np.full((h, w), np.inf, np.float32)
    fill = np.zeros((h, w, 3), np.float32)
    used = 0
    pts = pose.position + (equirect_directions(w, h) @ pose.world_to_cam) * target[..., None]
    for n_photo, n_depth, n_pose, n_rig in aligned:
        n_img = cv2.resize(n_photo, (w, h), interpolation=cv2.INTER_AREA)
        n_mask = _grow(_mask(n_rig, w, h)).astype(np.uint8) * 255
        n_d = cv2.resize(n_depth.astype(np.float32), (w, h), interpolation=cv2.INTER_NEAREST)
        q = (pts - n_pose.position) @ n_pose.world_to_cam.T
        u, v = directions_to_uv(q)
        out = _sample(np.dstack([n_img, n_mask]), u, v)
        seen = _sample(n_d, u, v, nearest=True)
        dist_n = np.linalg.norm(q, axis=-1)
        # Not hidden from the neighbour by something nearer, and never its own rider (its
        # mask, and anything near its own straight down, which its mask may have missed).
        valid = (seen > 0.8 * dist_n) & (out[..., 3] < 64) & ~_near_down(q, NEIGHBOUR_CAP_DEG)
        rgb = out[..., :3].astype(np.float32)
        rgb = rgb * _local_gain(img, rgb, valid & ring)
        dist = np.linalg.norm(pts - n_pose.position, axis=-1).astype(np.float32)
        take = valid & hole & (dist < best)
        if take.any():
            used += 1
        fill[take] = rgb[take]
        best[take] = dist[take]
    seen = hole & np.isfinite(best)
    out = img.copy()
    out[seen] = fill[seen]
    # What no neighbour saw: filled in from around it.
    missing = hole & ~seen
    _fill(out, missing, inpaint)
    inpainted = float(missing.sum() / max(hole.sum(), 1))
    stats: dict[str, Any] = {
        "version": NADIR_VERSION,
        "v0": V0,
        "width": w,
        "neighboursUsed": used,
        "fromNeighbours": round(float(seen.sum() / max(hole.sum(), 1)), 3),
        "inpainted": round(inpainted, 3),
        "riderShare": round(float(hole.mean()), 4),
        "detectorShare": round(float(seg.mean()), 4),
        "cameraHeightM": round(cam_m, 2),
        "alignment": scores,
        "fill": "lama" if inpaint is not None else "telea",
    }
    ang = _down_angle(pose, w, h)
    if hole.mean() < MIN_RIDER_SHARE:
        # Every capture here has someone or something under the camera: finding nothing
        # means the detector missed it. It's around straight down.
        stats["fallback"] = "no rider found under the camera"
        hole = (ang < NADIR_DISC_DEG) | (_whole_object(img, ang < NADIR_DISC_DEG) & (ang < OCCLUDER_DEG))
    else:
        stats.update(check_patch(img, out, hole, ring, inpainted))
        if not stats.get("rejected"):
            return _rgba(out, hole), stats
        # The neighbours' street doesn't fit: the rider is filled in from the street around
        # it instead (soft, but it hides them, which the viewer's blur often doesn't).
        stats["fallback"] = stats.pop("rejected")
        # The detector often finds only part of a helmet: grown to the whole object, and a
        # disc around straight down out to where most of what it found reaches.
        hole = _whole_object(img, hole) | (ang < np.percentile(ang[hole], 80))
    hole = _grow(hole)
    out = img.copy()
    _fill(out, hole, inpaint)
    stats.update(fromNeighbours=0.0, inpainted=1.0, riderShare=round(float(hole.mean()), 4))
    return _rgba(out, hole), stats


def _rgba(out: np.ndarray, hole: np.ndarray) -> np.ndarray:
    """The patch: rows V0..1 of the filled photo, alpha = the hole with a soft edge."""
    alpha = cv2.GaussianBlur(hole.astype(np.float32), (0, 0), FEATHER_PX)
    alpha = np.maximum(alpha, hole.astype(np.float32))
    r = band_rows(hole.shape[0])
    return np.dstack([np.clip(out[r:], 0, 255), alpha[r:] * 255]).astype(np.uint8)


def _whole_object(img: np.ndarray, part: np.ndarray) -> np.ndarray:
    """`part` grown to the whole object it belongs to by colour (GrabCut in the view looking
    straight down, seeded with `part`; far from straight down is street)."""
    h, w = part.shape
    view = equirect_to_view(np.clip(img, 0, 255).astype(np.uint8), FILL_VIEW)
    seed = equirect_to_view(part.astype(np.float32), FILL_VIEW) > 0.5
    if seed.sum() < 100:
        return part
    s = FILL_VIEW.size
    yy, xx = np.mgrid[0:s, 0:s]
    off = np.degrees(np.arctan(np.hypot(xx - (s - 1) / 2, yy - (s - 1) / 2) / FILL_VIEW.focal))
    gc = np.where(off > 55, cv2.GC_BGD, cv2.GC_PR_BGD).astype(np.uint8)
    gc[seed] = cv2.GC_PR_FGD
    gc[cv2.erode(seed.astype(np.uint8), np.ones((9, 9), np.uint8)) > 0] = cv2.GC_FGD
    try:
        cv2.grabCut(view, gc, None, np.zeros((1, 65)), np.zeros((1, 65)), 4, cv2.GC_INIT_WITH_MASK)
    except cv2.error:
        return part
    fg = ((gc == cv2.GC_FGD) | (gc == cv2.GC_PR_FGD)).astype(np.float32)
    r = band_rows(h)
    vals, wgt = sample_view(fg, equirect_directions(w, h)[r:], FILL_VIEW)
    grown = part.copy()
    grown[r:] |= (vals > 0.5) & (wgt > 0.05)
    return grown


def _fill(out: np.ndarray, missing: np.ndarray, inpaint: Inpainter | None = None) -> None:
    """Fill `missing` (in place) from around it: in a view looking straight down, where the
    street isn't stretched (filling the equirect itself left a pinwheel at its pole), with
    `inpaint` (LaMa) or Telea at half size; then the equirect at a quarter of the size for
    anything outside that view."""
    if not missing.any():
        return
    h, w = missing.shape
    view = equirect_to_view(np.clip(out, 0, 255).astype(np.uint8), FILL_VIEW)
    hole_v = (equirect_to_view(missing.astype(np.float32), FILL_VIEW) > 0.2).astype(np.uint8) * 255
    hole_v = cv2.dilate(hole_v, np.ones((5, 5), np.uint8))
    if inpaint is not None:
        painted = inpaint(view, hole_v > 0)
    else:
        small = FILL_VIEW.size // 2
        painted = cv2.inpaint(cv2.resize(view, (small, small), interpolation=cv2.INTER_AREA),
                              cv2.resize(hole_v, (small, small), interpolation=cv2.INTER_NEAREST), 9, cv2.INPAINT_TELEA)
        painted = cv2.GaussianBlur(painted, (0, 0), 2.0)
        painted = cv2.resize(painted, (FILL_VIEW.size, FILL_VIEW.size), interpolation=cv2.INTER_CUBIC)
    r = band_rows(h)
    vals, wgt = sample_view(painted.astype(np.float32), equirect_directions(w, h)[r:], FILL_VIEW)
    inside = np.zeros_like(missing)
    inside[r:] = missing[r:] & (wgt > 0.05)
    out[inside] = vals[inside[r:]]
    rest = missing & ~inside
    if rest.any():
        r0 = band_rows(h) - 32
        band = np.clip(out[r0:], 0, 255).astype(np.uint8)
        sm = cv2.resize(band, (w // 4, band.shape[0] // 4), interpolation=cv2.INTER_AREA)
        m_small = cv2.resize(rest[r0:].astype(np.uint8) * 255, (w // 4, band.shape[0] // 4), interpolation=cv2.INTER_NEAREST)
        m_small = cv2.dilate(m_small, np.ones((3, 3), np.uint8))
        up = cv2.resize(cv2.inpaint(sm, m_small, 5, cv2.INPAINT_TELEA), (w, band.shape[0]), interpolation=cv2.INTER_CUBIC)
        sub = rest[r0:]
        out[r0:][sub] = up.astype(np.float32)[sub]


def _ring(hole: np.ndarray, height: int, size: int = 25) -> np.ndarray:
    """Ground just outside the hole (below the patch's first row)."""
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (size, size))
    ring = (cv2.dilate(hole.astype(np.uint8), k) > 0) & ~hole
    ring[: band_rows(height)] = False
    return ring


def _grow(mask: np.ndarray) -> np.ndarray:
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * GROW_PX + 1, 2 * GROW_PX + 1))
    return cv2.dilate(mask.astype(np.uint8), k) > 0


def _near_down(q: np.ndarray, deg: float) -> np.ndarray:
    """Camera-frame directions (y down) within `deg` of the camera's straight down. The
    camera's own down is close enough to the world's for these level-ish rigs."""
    n = np.linalg.norm(q, axis=-1)
    return q[..., 1] / np.maximum(n, 1e-9) > np.cos(np.radians(deg))


def _down_angle(pose: Pose, w: int, h: int) -> np.ndarray:
    """Angle (deg) of each pixel's ray from the world's straight down."""
    world = equirect_directions(w, h) @ pose.world_to_cam
    return np.degrees(np.arccos(np.clip(-world[..., 2], -1, 1)))


def _yawed(r: np.ndarray, deg: float) -> np.ndarray:
    """world_to_cam turned about the world's vertical."""
    t = np.radians(deg)
    rz = np.array([[np.cos(t), -np.sin(t), 0], [np.sin(t), np.cos(t), 0], [0, 0, 1]])
    return r @ rz


def refine_pose(
    img: np.ndarray, pose: Pose, rider: np.ndarray, n: Neighbour, cam_m: float
) -> tuple[Pose, float, float]:
    """The neighbour's pose nudged (position ±2 m, yaw ±7.5°) so that its photo, carried
    onto the ground plane, matches this photo on the ground around the rider (zero-mean
    normalised correlation of blurred luminance, ALIGN_DEG from straight down). Returns
    (pose, score as given, score after); the pose moves only if that clearly helps."""
    w, h = ALIGN_W, ALIGN_W // 2
    def detail(x: np.ndarray) -> np.ndarray:
        # Fine texture only (cobbles, lines, kerbs): the rider's shadow and light are coarse
        # and travel with the camera, so they matched best with the neighbour moved onto us.
        g = cv2.cvtColor(np.clip(cv2.resize(x, (w, h), interpolation=cv2.INTER_AREA), 0, 255).astype(np.uint8),
                         cv2.COLOR_RGB2GRAY).astype(np.float32)
        return cv2.GaussianBlur(g, (0, 0), 0.8) - cv2.GaussianBlur(g, (0, 0), 4.0)

    me, other = detail(img), detail(n.photo)
    ang = _down_angle(pose, w, h)
    small_rider = cv2.resize(rider.astype(np.uint8), (w, h), interpolation=cv2.INTER_NEAREST) > 0
    zone = (ang > ALIGN_DEG[0]) & (ang < ALIGN_DEG[1]) & ~_grow(small_rider)
    if zone.sum() < 500:
        return n.pose, 0.0, 0.0
    world = (equirect_directions(w, h) @ pose.world_to_cam)[zone]
    down = np.maximum(-world[:, 2], 0.05)
    pts = pose.position + world * (cam_m / down)[:, None]
    a = me[zone]
    pad = np.concatenate([other[:, -4:], other, other[:, :4]], axis=1)

    def score(dx: float, dy: float, yaw: float) -> float:
        r = _yawed(n.pose.world_to_cam, yaw)
        q = (pts - (n.pose.position + np.array([dx, dy, 0.0]))) @ r.T
        u, v = directions_to_uv(q)
        b = cv2.remap(pad, (u * w - 0.5 + 4).astype(np.float32)[None], (v * h - 0.5).astype(np.float32)[None],
                      cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)[0]
        ok = ~_near_down(q, ALIGN_CAP_DEG)
        if ok.sum() < 300:
            return -1.0
        x, y = a[ok] - a[ok].mean(), b[ok] - b[ok].mean()
        return float((x * y).sum() / np.sqrt((x * x).sum() * (y * y).sum() + 1e-6))

    before = score(0, 0, 0)
    # Moving costs a little: along a street with lengthwise lines a slide barely changes the
    # score, and the given pose is usually close (reconstructed ones within ~0.1 m).
    cost = lambda dx, dy, dyaw: ALIGN_COST_M * float(np.hypot(dx, dy)) + ALIGN_COST_DEG * abs(dyaw)  # noqa: E731
    best = (before, 0.0, 0.0, 0.0)
    for step_m, step_deg, reach in ((0.5, 2.5, 4), (0.125, 0.75, 3)):
        _, cx, cy, cyaw = best
        for dx in cx + step_m * np.arange(-reach, reach + 1):
            for dy in cy + step_m * np.arange(-reach, reach + 1):
                for dyaw in cyaw + step_deg * np.arange(-3, 4):
                    s = score(dx, dy, dyaw) - cost(dx, dy, dyaw)
                    if s > best[0]:
                        best = (s, dx, dy, dyaw)
    _, dx, dy, dyaw = best
    after = best[0] + cost(dx, dy, dyaw)
    if best[0] < before + 0.03:
        return n.pose, before, before
    moved = Pose(n.pose.position + np.array([dx, dy, 0.0]), _yawed(n.pose.world_to_cam, dyaw))
    return moved, before, after


def occluders(img: np.ndarray, pose: Pose, rider: np.ndarray, near: list[Neighbour], cam_m: float) -> np.ndarray:
    """Pixels near straight down where this photo disagrees with the ground the (aligned)
    neighbours saw there, in parts that touch the rider or straight down: things carried
    with the camera that the rig detector missed. Empty when that can't be told."""
    w, h = WIDTH // 2, HEIGHT // 2
    none = np.zeros((HEIGHT, WIDTH), bool)
    if not near:
        return none
    ang = _down_angle(pose, w, h)
    zone = ang < OCCLUDER_DEG
    small = cv2.resize(img, (w, h), interpolation=cv2.INTER_AREA)
    rider_s = cv2.resize(rider.astype(np.uint8), (w, h), interpolation=cv2.INTER_NEAREST) > 0
    world = equirect_directions(w, h) @ pose.world_to_cam
    pts = pose.position + world * (cam_m / np.maximum(-world[..., 2], 0.05))[..., None]
    lab = lambda x: cv2.GaussianBlur(  # noqa: E731
        cv2.cvtColor(np.clip(x, 0, 255).astype(np.uint8), cv2.COLOR_RGB2LAB).astype(np.float32), (0, 0), 2.0)
    me = lab(small)
    me_tex = _texture(small)
    diffs = []
    for n in near:
        q = (pts - n.pose.position) @ n.pose.world_to_cam.T
        u, v = directions_to_uv(q)
        n_img = cv2.resize(n.photo, (w, h), interpolation=cv2.INTER_AREA)
        n_rig = _mask(n.rig, w, h).astype(np.uint8) * 255
        out = _sample(np.dstack([n_img, n_rig]), u, v).astype(np.float32)
        n_d = cv2.resize(n.depth.astype(np.float32), (w, h), interpolation=cv2.INTER_NEAREST)
        seen = _sample(n_d, u, v, nearest=True)
        sees = (out[..., 3] < 64) & ~_near_down(q, NEIGHBOUR_CAP_DEG) & (seen > 0.8 * np.linalg.norm(q, axis=-1))
        ok = zone & sees
        # Colour matched on street farther out, past anything the detector missed.
        calib = sees & (ang > 35) & (ang < 60) & ~_grow(rider_s)
        if calib.sum() < 200 or not ok.any():
            continue
        gain = np.median(small[calib] + 2, 0) / np.median(out[calib][:, :3] + 2, 0)
        d = np.linalg.norm(me - lab(out[..., :3] * gain), axis=-1)
        # Flat here where the neighbour saw texture: a nadir painted over by the camera's
        # software (a grey disc, a logo) can be the street's own colour. One-sided, since a
        # neighbour's view from afar is the blurrier one.
        flat = (me_tex < FLAT_TEX) & (_texture(out[..., :3] * gain) > me_tex + FLAT_TEX)
        diffs.append(np.where(ok, np.where(flat, np.maximum(d, OCCLUDER_DE + 1), d), np.nan))
    if not diffs:
        return none
    stack = np.stack(diffs)
    have = np.isfinite(stack).any(0)
    d = np.where(have, np.nanmin(np.where(np.isfinite(stack), stack, np.inf), 0), 0)
    occ = (have & (d > OCCLUDER_DE)).astype(np.uint8)
    occ = cv2.morphologyEx(occ, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    occ = cv2.morphologyEx(occ, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)))
    # The street itself (the outer part, past most riders) disagreeing means the neighbours
    # don't line up after all: no answer.
    street = zone & (ang > 30) & ~_grow(rider_s)
    if street.sum() > 100 and occ[street].mean() > 0.5:
        return none
    n_cc, cc = cv2.connectedComponents(occ)
    seed = (ang < 12) | rider_s
    keep = np.isin(cc, np.unique(cc[seed & (occ > 0)])) & (cc > 0)
    # Fill holes inside what is kept (a helmet's vents, a car roof's reflections).
    filled = keep.astype(np.uint8) * 255
    flood = filled.copy()
    cv2.floodFill(flood, np.zeros((h + 2, w + 2), np.uint8), (0, 0), 255)
    filled = (filled > 0) | (flood == 0)
    return cv2.resize(filled.astype(np.uint8), (WIDTH, HEIGHT), interpolation=cv2.INTER_NEAREST) > 0


def _texture(rgb: np.ndarray) -> np.ndarray:
    """Local standard deviation of luminance (~3 px), 0 on a flat colour."""
    g = cv2.cvtColor(np.clip(rgb, 0, 255).astype(np.uint8), cv2.COLOR_RGB2GRAY).astype(np.float32)
    m = cv2.GaussianBlur(g, (0, 0), 3.0)
    return np.sqrt(np.maximum(cv2.GaussianBlur(g * g, (0, 0), 3.0) - m * m, 0))


def seam_score(photo: np.ndarray, patched: np.ndarray, hole: np.ndarray) -> float:
    """Colour step across the patch's border relative to the photo's own steps nearby
    (~1 when the border can't be seen)."""
    lab = cv2.cvtColor(np.clip(patched, 0, 255).astype(np.uint8), cv2.COLOR_RGB2LAB).astype(np.float32)
    ref = cv2.cvtColor(np.clip(photo, 0, 255).astype(np.uint8), cv2.COLOR_RGB2LAB).astype(np.float32)
    k = np.ones((3, 3), np.uint8)
    edge = (cv2.dilate(hole.astype(np.uint8), k) > 0) & ~(cv2.erode(hole.astype(np.uint8), k) > 0)
    near = (cv2.dilate(hole.astype(np.uint8), np.ones((15, 15), np.uint8)) > 0) & ~hole & ~edge
    edge[: band_rows(hole.shape[0])] = False
    near[: band_rows(hole.shape[0])] = False
    if edge.sum() < 50 or near.sum() < 50:
        return 0.0

    def grad(img: np.ndarray) -> np.ndarray:
        gx = cv2.Sobel(img, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(img, cv2.CV_32F, 0, 1, ksize=3)
        return np.sqrt((gx**2 + gy**2).sum(-1))

    return round(float(grad(lab)[edge].mean() / max(grad(ref)[near].mean(), 1e-3)), 2)


def check_patch(
    img: np.ndarray, out: np.ndarray, hole: np.ndarray, ring: np.ndarray, inpainted: float
) -> dict[str, Any]:
    """Stage 4b C0: is the patch better than the viewer's blur? It should look like the
    street around it: the same mean colour as the ring of ground outside it, and no more
    pixels unlike that ground than the ring itself has (a pasted car, sky, a purple rider),
    and its border no sharper than the photo's own edges nearby. Judged in the view looking
    straight down, as it's seen. {"rejected": reason} when it isn't, plus the numbers."""
    r = band_rows(img.shape[0])
    soft = np.maximum(cv2.GaussianBlur(hole.astype(np.float32), (0, 0), FEATHER_PX), hole)[..., None]
    seam = seam_score(img, img * (1 - soft) + out * soft, hole) if hole[r:].any() else 0.0
    img, out = equirect_to_view(img, CHECK_VIEW), equirect_to_view(out, CHECK_VIEW)
    hole = equirect_to_view(hole.astype(np.float32), CHECK_VIEW) > 0.5
    ring = equirect_to_view(ring.astype(np.float32), CHECK_VIEW) > 0.5
    if ring.sum() < 200 or hole.sum() < 50:
        return {}
    lab_img = cv2.cvtColor(np.clip(img, 0, 255).astype(np.uint8), cv2.COLOR_RGB2LAB).astype(np.float32)
    lab_out = cv2.cvtColor(np.clip(out, 0, 255).astype(np.uint8), cv2.COLOR_RGB2LAB).astype(np.float32)
    street = np.median(lab_img[ring], 0)
    ring_de = np.linalg.norm(lab_img[ring] - street, axis=-1)
    hole_de = np.linalg.norm(lab_out[hole] - street, axis=-1)
    far = max(30.0, float(np.percentile(ring_de, 90)))
    tint = float(np.linalg.norm(np.median(lab_out[hole], 0) - street))
    odd = float((hole_de > far).mean() - (ring_de > far).mean())
    # Sky or a reflection carried down from a neighbour: brighter than anything around it.
    bright = float((lab_out[hole][:, 0] > np.percentile(lab_img[ring][:, 0], 99) + 10).mean())
    res: dict[str, Any] = {"tint": round(tint, 1), "unlike": round(odd, 3), "bright": round(bright, 3), "seam": seam}
    if inpainted > MAX_INPAINTED:
        res["rejected"] = "the neighbours saw too little of the ground"
    elif tint > MAX_TINT:
        res["rejected"] = "its colour doesn't match the street around it"
    elif odd > MAX_UNLIKE or bright > MAX_BRIGHT:
        res["rejected"] = "it has things in it that aren't the street around it"
    elif seam > MAX_SEAM:
        res["rejected"] = "its edge shows against the photo"
    return res


def _local_gain(photo: np.ndarray, warped: np.ndarray, ring: np.ndarray) -> np.ndarray:
    """(H,W,3) brightness/colour gain that makes `warped` match `photo` on `ring` (ground just
    outside the rider), spread smoothly inwards (normalised blur), so the patch meets the
    photo without a step even where light differs around the rider (a shadow on one side)."""
    if ring.sum() < 200:
        return np.ones_like(photo)
    wgt = ring.astype(np.float32)
    ratio = (photo + 2) / (warped + 2)
    sigma = 40.0
    num = cv2.GaussianBlur(ratio * wgt[..., None], (0, 0), sigma)
    den = cv2.GaussianBlur(wgt, (0, 0), sigma)[..., None]
    mean = (ratio[ring].mean(0))[None, None]
    local = np.where(den > 1e-3, num / np.maximum(den, 1e-6), mean)
    # Far from the ring the local estimate fades into the overall one.
    trust = np.clip(den / 0.05, 0, 1)
    return np.clip(local * trust + mean * (1 - trust), 0.6, 1.6).astype(np.float32)


def save(pano_dir: Path, patch: np.ndarray, info: dict[str, Any]) -> None:
    """nadir.png (unless rejected: then none, and any older one goes) and nadir.json."""
    png = pano_dir / "nadir.png"
    pano_dir.mkdir(parents=True, exist_ok=True)
    if info.get("rejected"):
        png.unlink(missing_ok=True)
    else:
        tmp = png.with_suffix(".tmp.png")
        cv2.imwrite(str(tmp), cv2.cvtColor(patch, cv2.COLOR_RGBA2BGRA), [cv2.IMWRITE_PNG_COMPRESSION, 6])
        tmp.replace(png)
    tmp_json = pano_dir / "nadir.tmp.json"
    tmp_json.write_text(json.dumps(info))
    tmp_json.replace(pano_dir / "nadir.json")


def without_rider(pano_dir: Path, photo: np.ndarray) -> np.ndarray:
    """The photo with the pano's stored patch (nadir.png) laid over it, if there is one of
    the current version (an older one may be one the current check would reject)."""
    try:
        version = json.loads((pano_dir / "nadir.json").read_text()).get("version")
    except (OSError, ValueError):
        return photo
    patch = cv2.imread(str(pano_dir / "nadir.png"), cv2.IMREAD_UNCHANGED) if version == NADIR_VERSION else None
    if patch is None or patch.ndim != 3 or patch.shape[2] != 4:
        return photo
    return apply_patch(photo, cv2.cvtColor(patch, cv2.COLOR_BGRA2RGBA))


def apply_patch(photo: np.ndarray, patch: np.ndarray) -> np.ndarray:
    """The photo (H,W,3 uint8, any size) with the patch (RGBA rows V0..1) laid over it."""
    h, w = photo.shape[:2]
    r = band_rows(h)
    p = cv2.resize(patch, (w, h - r), interpolation=cv2.INTER_LINEAR).astype(np.float32)
    a = p[..., 3:] / 255
    out = photo.copy()
    out[r:] = np.clip(photo[r:].astype(np.float32) * (1 - a) + p[..., :3] * a, 0, 255).astype(np.uint8)
    return out
