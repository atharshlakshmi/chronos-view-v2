"""The street under the camera, without the person who took the photos (12-01).

Mapillary's panoramas here were taken by a cyclist with the camera above their head: the
rider, the bike and the handlebar fill the bottom of every panorama (rig.png marks them,
pipeline/rig.py). The viewer used to blur a fixed band straight down, which left the rider
visible whenever you looked down.

The neighbouring panoramas of the same capture run, ~3 m ahead and behind, saw the ground
under this rider from where they stood. Here:

1. The rider's area of this panorama is given the depth of the ground, a plane at the
   camera's height (measured on this pano's own depth just outside the rider; ~2.2 m after
   calibration), since the rider's own depth is what hides it.
2. Each neighbour's photo is carried into this view onto that ground, wherever nothing
   nearer stood between the neighbour and the point (its depth there is not much shorter)
   and never from its own rider. Agreement of the two depths isn't required: the ground's
   true height varies by tens of centimetres, and requiring it left most of the ground
   empty. Each pixel takes the neighbour that saw it from closest, colour-matched to this
   photo on a ring of ground just outside the rider.
3. What no neighbour saw is filled in from its surroundings (OpenCV inpainting, at a
   quarter of the size: soft, but no person).
4. Each neighbour's part is matched to this photo's brightness and colour on the ground
   just outside the rider, as a smooth gain spread inwards (a shadow on one side stays
   matched there), so the patch meets the photo without a visible edge.

The result is a patch for the bottom of the panorama (rows from V0 down), RGBA with a soft
edge, laid over the photo by the viewer and by the backend before a look is made.
"""

from __future__ import annotations

from typing import Any

import cv2
import numpy as np

from backend.pipeline.consistency import Pose, _sample
from backend.pipeline.depth import SKY_M
from backend.pipeline.equirect import directions_to_uv, equirect_directions

NADIR_VERSION = "nadir-v1"
V0 = 0.55  # the patch covers v = V0 (10° below the horizon) to the bottom
WIDTH, HEIGHT = 2048, 1024  # the full equirect the patch is cut from
CAMERA_HEIGHT_M = 2.2
GROW_PX = 6  # the rider mask is grown by this much (it hugs the outline)
FEATHER_PX = 4.0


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
    return float(np.clip(np.median(heights[ok]), 1.2, 4.0))


def _mask(rig: np.ndarray | None, width: int, height: int) -> np.ndarray:
    """The rider's area (bool), grown a little; the plain bottom of the pano without a mask."""
    if rig is None:
        v = (np.arange(height) + 0.5) / height
        return np.repeat((v > 0.8)[:, None], width, axis=1)
    m = cv2.resize(rig.astype(np.uint8) * 255, (width, height), interpolation=cv2.INTER_NEAREST) > 127
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * GROW_PX + 1, 2 * GROW_PX + 1))
    return cv2.dilate(m.astype(np.uint8), k) > 0


def clean_nadir(
    photo: np.ndarray,
    depth: np.ndarray,
    pose: Pose,
    rig: np.ndarray | None,
    neighbours: list[tuple[np.ndarray, np.ndarray, Pose, np.ndarray | None]],
) -> tuple[np.ndarray, dict[str, Any]]:
    """(patch RGBA uint8 of rows V0..1 at WIDTH, stats). `neighbours`: (photo, depth, pose,
    rig) of panoramas near this one, in the same world frame as `pose`."""
    w, h = WIDTH, HEIGHT
    img = cv2.resize(photo, (w, h), interpolation=cv2.INTER_AREA).astype(np.float32)
    hole = _mask(rig, w, h)
    own = cv2.resize(depth.astype(np.float32), (w, h), interpolation=cv2.INTER_NEAREST)
    # A ring of ground just outside the rider: the camera's height, and the neighbours'
    # colours matched to this photo.
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (25, 25))
    ring = (cv2.dilate(hole.astype(np.uint8), k) > 0) & ~hole
    ring[: band_rows(h)] = False
    cam_m = camera_height(own, pose, ring)
    target = np.where(hole, ground_depth(pose, w, h, cam_m), own)

    best = np.full((h, w), np.inf, np.float32)
    fill = np.zeros((h, w, 3), np.float32)
    used = 0
    pts = pose.position + (equirect_directions(w, h) @ pose.world_to_cam) * target[..., None]
    for n_photo, n_depth, n_pose, n_rig in neighbours:
        n_img = cv2.resize(n_photo, (w, h), interpolation=cv2.INTER_AREA)
        n_mask = _mask(n_rig, w, h).astype(np.uint8) * 255
        n_d = cv2.resize(n_depth.astype(np.float32), (w, h), interpolation=cv2.INTER_NEAREST)
        q = (pts - n_pose.position) @ n_pose.world_to_cam.T
        u, v = directions_to_uv(q)
        out = _sample(np.dstack([n_img, n_mask]), u, v)
        seen = _sample(n_d, u, v, nearest=True)
        dist_n = np.linalg.norm(q, axis=-1)
        # Not hidden from the neighbour by something nearer, and never its own rider.
        valid = (seen > 0.8 * dist_n) & (out[..., 3] < 64)
        rgb = out[..., :3].astype(np.float32)
        rgb = rgb * _local_gain(img, rgb, valid & ring)
        valid &= hole
        dist = np.linalg.norm(pts - n_pose.position, axis=-1).astype(np.float32)
        take = valid & hole & (dist < best)
        if take.any():
            used += 1
        fill[take] = rgb[take]
        best[take] = dist[take]
    seen = hole & np.isfinite(best)
    out = img.copy()
    out[seen] = fill[seen]
    # What no neighbour saw: filled in from around it, at a quarter of the size.
    missing = hole & ~seen
    if missing.any():
        r0 = band_rows(h) - 32
        band = np.clip(out[r0:], 0, 255).astype(np.uint8)
        small = cv2.resize(band, (w // 4, band.shape[0] // 4), interpolation=cv2.INTER_AREA)
        m_small = cv2.resize(missing[r0:].astype(np.uint8) * 255, (w // 4, band.shape[0] // 4), interpolation=cv2.INTER_NEAREST)
        m_small = cv2.dilate(m_small, np.ones((3, 3), np.uint8))
        painted = cv2.inpaint(small, m_small, 5, cv2.INPAINT_TELEA)
        up = cv2.resize(painted, (w, band.shape[0]), interpolation=cv2.INTER_CUBIC).astype(np.float32)
        sub = missing[r0:]
        out[r0:][sub] = up[sub]
    alpha = cv2.GaussianBlur(hole.astype(np.float32), (0, 0), FEATHER_PX)
    alpha = np.maximum(alpha, hole.astype(np.float32))
    r = band_rows(h)
    rgba = np.dstack([np.clip(out[r:], 0, 255), alpha[r:] * 255]).astype(np.uint8)
    stats = {
        "version": NADIR_VERSION,
        "v0": V0,
        "width": w,
        "neighboursUsed": used,
        "fromNeighbours": round(float(seen.sum() / max(hole.sum(), 1)), 3),
        "inpainted": round(float(missing.sum() / max(hole.sum(), 1)), 3),
        "riderShare": round(float(hole.mean()), 4),
        "cameraHeightM": round(cam_m, 2),
    }
    return rgba, stats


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


def apply_patch(photo: np.ndarray, patch: np.ndarray) -> np.ndarray:
    """The photo (H,W,3 uint8, any size) with the patch (RGBA rows V0..1) laid over it."""
    h, w = photo.shape[:2]
    r = band_rows(h)
    p = cv2.resize(patch, (w, h - r), interpolation=cv2.INTER_LINEAR).astype(np.float32)
    a = p[..., 3:] / 255
    out = photo.copy()
    out[r:] = np.clip(photo[r:].astype(np.float32) * (1 - a) + p[..., :3] * a, 0, 255).astype(np.uint8)
    return out
