"""Shared looks (Stage 6c B): one appearance for a street, projected into every stop.

A few stops are keyframes; each stop's look is then *baked*:
- each keyframe look is carried into the stop through the two calibrated depth maps
  (`consistency.warp_to`, valid where both see the same surface), never from the
  keyframe's camera rig;
- a surface takes the look of the keyframe that sees it **closest** (soft at near-ties).
  The choice depends only on the point and the keyframe positions, not on the stop, so the
  same building gets the same pixels whichever stop you stand at;
- but only where that keyframe saw it at a similar resolution: if the keyframe is more than
  MAG_LO× (fully at MAG_HI×) farther from the surface than the stop, a few keyframe pixels
  would be smeared over many (the near ground, thin poles), so the stop's **own** look
  shows there instead;
- sky comes from the first keyframe that sees it (one sky for the street);
- everything else (the rig, things no keyframe saw well) is the stop's own look, made
  with the shared street as its reference so its style matches; without one, the photo
  colour-matched to the baked look.
"""

from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

from backend.pipeline.consistency import Pose, warp_to
from backend.pipeline.depth import SKY_M
from backend.pipeline.equirect import equirect_directions

APPEARANCE_VERSION = "appearance-v3"  # v3: baked Snow stops finished on the photo (pipeline/snow.py)
KEYFRAME_EVERY = 4
TIE = 0.12  # relative distance over which two keyframes share a surface
MAG_LO, MAG_HI = 1.6, 2.6  # keyframe/stop distance ratio: full trust below, none above
MAX_KEYFRAMES = 3  # nearest keyframes considered per stop
FEATHER_PX = 3.0


@dataclass(frozen=True)
class Keyframe:
    rgb: np.ndarray  # look, (H, W, 3) uint8
    depth: np.ndarray  # metres
    pose: Pose
    rig: np.ndarray | None = None  # bool, any size: pixels never carried to other stops


@dataclass(frozen=True)
class Baked:
    rgb: np.ndarray
    shared: np.ndarray  # (H, W) float 0..1: weight of the keyframes (1 − weight of the fill)
    owner: np.ndarray  # (H, W) int: keyframe index (in the list given), -1 = fill


def keyframe_indices(n: int, every: int = KEYFRAME_EVERY) -> list[int]:
    """Every `every`-th stop, plus the last one (so no stop is far from a keyframe)."""
    if n <= 0:
        return []
    idx = list(range(0, n, every))
    if idx[-1] != n - 1:
        idx.append(n - 1)
    return idx


def nearest_keyframes(pose: Pose, keyframes: list[Keyframe], k: int = MAX_KEYFRAMES) -> list[int]:
    d = [float(np.linalg.norm(kf.pose.position - pose.position)) for kf in keyframes]
    return sorted(range(len(keyframes)), key=lambda i: (d[i], i))[:k]


def match_colour(src: np.ndarray, ref: np.ndarray, mask_src: np.ndarray, mask_ref: np.ndarray) -> np.ndarray:
    """Per-channel mean/std transfer of `src` (over `mask_src`) to `ref` (over `mask_ref`)."""
    if mask_src.sum() < 50 or mask_ref.sum() < 50:
        return src
    out = src.astype(np.float32)
    for c in range(3):
        a, b = out[..., c][mask_src], ref[..., c][mask_ref].astype(np.float32)
        out[..., c] = (out[..., c] - a.mean()) / (a.std() + 1e-3) * b.std() + b.mean()
    return np.clip(out, 0, 255).astype(np.uint8)


def _carry(kf: Keyframe, depth: np.ndarray, pose: Pose, width: int, height: int) -> tuple[np.ndarray, np.ndarray]:
    """Keyframe look in the stop's view (rgb float) and where it is valid (rig excluded)."""
    rig = np.zeros(kf.rgb.shape[:2], np.uint8)
    if kf.rig is not None:
        rig = cv2.resize(kf.rig.astype(np.uint8) * 255, (kf.rgb.shape[1], kf.rgb.shape[0]), interpolation=cv2.INTER_NEAREST)
    rgba = np.dstack([kf.rgb, rig])
    out, valid = warp_to(rgba, kf.depth, kf.pose, depth, pose, width, height)
    return out[..., :3].astype(np.float32), valid & (out[..., 3] < 64)


def bake(
    photo: np.ndarray,
    depth: np.ndarray,
    pose: Pose,
    keyframes: list[Keyframe],
    width: int,
    height: int,
    own: np.ndarray | None = None,
    order: list[int] | None = None,
    mag: tuple[float, float] = (MAG_LO, MAG_HI),
) -> Baked:
    """The stop's look from the keyframes (indices in `order`, default: the nearest ones),
    filled with `own` (the stop's own look) or else the colour-matched photo. `mag`: the
    keyframe/stop distance ratios of full and no trust (borrowed looks, with no own look
    to fall back on, accept a softer near ground over the bare photo)."""
    idx = sorted(order if order is not None else nearest_keyframes(pose, keyframes))
    d = cv2.resize(depth.astype(np.float32), (width, height), interpolation=cv2.INTER_NEAREST)
    sky = d >= SKY_M * 0.99
    pts = pose.position + (equirect_directions(width, height) @ pose.world_to_cam) * d[..., None]
    looks, valids, dists = [], [], []
    for j in idx:
        rgb, valid = _carry(keyframes[j], d, pose, width, height)
        looks.append(rgb)
        valids.append(valid)
        dists.append(np.linalg.norm(pts - keyframes[j].pose.position, axis=-1))
    valid = np.stack(valids)  # (K, H, W)
    dist = np.stack(dists)
    solid = valid & ~sky[None]
    dmin = np.where(solid, dist, np.inf).min(axis=0)
    rel = np.where(solid, dist / np.maximum(dmin, 1e-6) - 1.0, np.inf)
    share = np.where(solid, np.exp(-((rel / TIE) ** 2)), 0.0).astype(np.float32)
    ratio = dmin / np.maximum(d, 1e-3)
    quality = np.clip((mag[1] - ratio) / (mag[1] - mag[0]), 0, 1).astype(np.float32)
    owner = np.full((height, width), -1, np.int64)
    has_solid = solid.any(axis=0)
    owner[has_solid] = np.array(idx)[np.argmin(np.where(solid, dist, np.inf), axis=0)][has_solid]
    trust = np.where(has_solid, quality, 0.0).astype(np.float32)
    # Sky: the first keyframe (lowest index) that sees it.
    sky_seen = valid & sky[None]
    first_sky = np.argmax(sky_seen, axis=0)
    has_sky = sky_seen.any(axis=0)
    for k in range(len(idx)):
        take = has_sky & (first_sky == k)
        share[k][take] = 1.0
        owner[take] = idx[k]
    trust[has_sky] = 1.0
    total = share.sum(axis=0)
    blended = (np.stack(looks) * share[..., None]).sum(axis=0) / np.maximum(total, 1e-6)[..., None]
    trust = np.where(total > 1e-6, trust, 0.0).astype(np.float32)
    # Feather only inwards from untrusted areas, so trusted surfaces stay exact.
    soft = 1.0 - cv2.GaussianBlur(1.0 - trust, (0, 0), FEATHER_PX)
    w = np.clip(np.minimum(trust, soft), 0, 1)
    owner[w < 0.5] = -1
    if own is not None:
        fill = cv2.resize(own, (width, height), interpolation=cv2.INTER_AREA).astype(np.float32)
    else:
        small = cv2.resize(photo, (width, height), interpolation=cv2.INTER_AREA)
        fill = match_colour(small, blended.astype(np.uint8), w < 0.5, w >= 0.5).astype(np.float32)
    out = blended * w[..., None] + fill * (1 - w[..., None])
    return Baked(np.clip(out, 0, 255).astype(np.uint8), w, owner)
