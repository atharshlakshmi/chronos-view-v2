"""Tour consistency (Stage 6): carry a look from one stop to the next.

Poses: position in ENU metres (relative to the route's first stop) and the world(ENU)→camera
rotation (Mapillary computed_rotation via Rodrigues, else a level camera at the heading;
same as panoRotation in frontend/src/viewer/viewMath.ts without the viewer-frame part).
Camera frame: x right, y down, z forward (OpenSfM). Depth maps are distance along the ray,
calibrated so the ground is 2.2 m below every camera, so stops share one height.

Warp (backward, so there are no holes): for each pixel of the target pano, its 3D point from
the target's depth is projected into the source pano and the source look is sampled there.
A pixel is valid when the source saw the same surface (its depth agrees) or both see sky.
"""

from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

from backend.pipeline.depth import SKY_M
from backend.pipeline.equirect import directions_to_uv, equirect_directions
from backend.pipeline.geo import to_enu

_PAD = 2


@dataclass(frozen=True)
class Pose:
    position: np.ndarray  # (3,) ENU metres
    world_to_cam: np.ndarray  # (3, 3)


def rodrigues(r: tuple[float, float, float] | list[float]) -> np.ndarray:
    v = np.asarray(r, np.float64)
    th = float(np.linalg.norm(v))
    if th < 1e-12:
        return np.eye(3)
    k = v / th
    kx = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
    return np.eye(3) + np.sin(th) * kx + (1 - np.cos(th)) * (kx @ kx)


def world_to_cam(heading_deg: float, rotation: list[float] | None) -> np.ndarray:
    """ENU → camera, mirroring panoRotation (frontend) minus its viewer-frame factor."""
    if rotation:
        return rodrigues(rotation)
    h = np.radians(heading_deg)
    # Rows: camera right, down, forward in ENU.
    return np.array([[np.cos(h), -np.sin(h), 0], [0, 0, -1], [np.sin(h), np.cos(h), 0]])


def stop_pose(origin: tuple[float, float], lat: float, lng: float, heading: float, rotation: list[float] | None) -> Pose:
    x, y = to_enu(origin[0], origin[1], lat, lng)
    return Pose(np.array([x, y, 0.0]), world_to_cam(heading, rotation))


def sun_in_image(bearing_deg: float, altitude_deg: float, w2c: np.ndarray) -> tuple[int, int]:
    """World sun → (azimuth, elevation) in the pano's image frame, whole degrees (as the
    frontend's sunInImage)."""
    b, a = np.radians(bearing_deg), np.radians(altitude_deg)
    d = np.array([np.sin(b) * np.cos(a), np.cos(b) * np.cos(a), np.sin(a)])
    c = w2c @ d
    az = int(np.floor(np.degrees(np.arctan2(c[0], c[2])) + 0.5))
    el = int(np.floor(np.degrees(-np.arcsin(np.clip(c[1] / np.linalg.norm(c), -1, 1))) + 0.5))
    return (180 if az == -180 else az), el


def _sample(img: np.ndarray, u: np.ndarray, v: np.ndarray, nearest: bool = False) -> np.ndarray:
    """Sample an equirect at (u, v) in [0,1), wrapping around horizontally."""
    h, w = img.shape[:2]
    padded = np.concatenate([img[:, -_PAD:], img, img[:, :_PAD]], axis=1)
    mx = (u * w - 0.5 + _PAD).astype(np.float32)
    my = np.clip(v * h - 0.5, 0, h - 1).astype(np.float32)
    interp = cv2.INTER_NEAREST if nearest else cv2.INTER_LINEAR
    return cv2.remap(padded, mx, my, interp, borderMode=cv2.BORDER_REPLICATE)


def warp_to(
    src_rgb: np.ndarray,
    src_depth: np.ndarray,
    src: Pose,
    dst_depth: np.ndarray,
    dst: Pose,
    width: int,
    height: int,
) -> tuple[np.ndarray, np.ndarray]:
    """Source look as seen from the target pano: (rgb uint8 (H,W,3), valid bool (H,W))."""
    rgb = cv2.resize(src_rgb, (width, height), interpolation=cv2.INTER_AREA)
    s_depth = cv2.resize(src_depth.astype(np.float32), (width, height), interpolation=cv2.INTER_NEAREST)
    d_depth = cv2.resize(dst_depth.astype(np.float32), (width, height), interpolation=cv2.INTER_NEAREST)
    dirs = equirect_directions(width, height)  # target camera frame
    d_sky = d_depth >= SKY_M * 0.99
    world_dirs = dirs @ dst.world_to_cam  # = R^T d per pixel
    pts = dst.position + world_dirs * d_depth[..., None]
    q = (pts - src.position) @ src.world_to_cam.T
    q = np.where(d_sky[..., None], world_dirs @ src.world_to_cam.T, q)
    u, v = directions_to_uv(q)
    out = _sample(rgb, u, v)
    seen = _sample(s_depth, u, v, nearest=True)
    s_sky = seen >= SKY_M * 0.99
    dist = np.linalg.norm(q, axis=-1)
    valid = np.where(d_sky, s_sky, (~s_sky) & (np.abs(dist - seen) <= 0.08 * seen + 0.25))
    return out, valid


@dataclass(frozen=True)
class Splat:
    rgb: np.ndarray  # (H, W, 3) uint8
    dist: np.ndarray  # (H, W) metres from the camera; SKY_M for sky; inf where nothing landed
    covered: np.ndarray  # (H, W) bool


def splat_to(
    src_rgb: np.ndarray,
    src_depth: np.ndarray,
    src: Pose,
    cam: Pose,
    width: int,
    height: int,
    exclude: np.ndarray | None = None,
    oversample: int = 2,
    fill: int = 0,
) -> Splat:
    """Forward-project a pano through its depth into an equirect camera at another pose
    (nearest surface wins; sky keeps its direction). Unlike `warp_to`, the target needs no
    depth of its own, so this renders in-between views (the viewer's walk midpoint).
    `exclude` (source-shaped, truthy = drop) removes e.g. the camera rig; `fill` passes close
    small cracks (each pass grows surfaces by one pixel into empty space)."""
    sw, sh = width * oversample, height * oversample
    rgb = cv2.resize(src_rgb, (sw, sh), interpolation=cv2.INTER_AREA)
    depth = cv2.resize(src_depth.astype(np.float32), (sw, sh), interpolation=cv2.INTER_NEAREST)
    keep = np.ones((sh, sw), bool)
    if exclude is not None:
        keep &= cv2.resize(exclude.astype(np.float32), (sw, sh), interpolation=cv2.INTER_NEAREST) < 0.5
    sky = depth >= SKY_M * 0.99
    world_dirs = equirect_directions(sw, sh) @ src.world_to_cam
    pts = src.position + world_dirs * depth[..., None]
    q = (pts - cam.position) @ cam.world_to_cam.T
    q = np.where(sky[..., None], world_dirs @ cam.world_to_cam.T, q)
    dist = np.where(sky, SKY_M, np.linalg.norm(q, axis=-1))
    u, v = directions_to_uv(q)
    col = np.minimum((u * width).astype(np.int64), width - 1)
    row = np.minimum((v * height).astype(np.int64), height - 1)
    idx = (row * width + col)[keep]
    d = dist[keep]
    order = np.argsort(d, kind="stable")
    first_idx, first = np.unique(idx[order], return_index=True)
    pick = order[first]
    out_rgb = np.zeros((height * width, 3), np.uint8)
    out_dist = np.full(height * width, np.inf, np.float32)
    out_rgb[first_idx] = rgb[keep][pick]
    out_dist[first_idx] = d[pick]
    out_rgb, out_dist = out_rgb.reshape(height, width, 3), out_dist.reshape(height, width)
    for _ in range(fill):
        _fill_from_nearest(out_rgb, out_dist)
    return Splat(out_rgb, out_dist, np.isfinite(out_dist))


def _fill_from_nearest(rgb: np.ndarray, dist: np.ndarray) -> None:
    """One pass: each empty pixel takes its nearest-surface 8-neighbour (wraps horizontally),
    closing the cracks a forward splat leaves where a surface is magnified."""
    empty = ~np.isfinite(dist)
    if not empty.any():
        return
    best_d = np.full(dist.shape, np.inf, np.float32)
    best_rgb = np.zeros_like(rgb)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            if dy == 0 and dx == 0:
                continue
            nd = np.roll(dist, (dy, dx), axis=(0, 1))
            if dy:  # no wrap across the poles
                nd[0 if dy > 0 else -1] = np.inf
            better = nd < best_d
            best_d = np.where(better, nd, best_d)
            best_rgb = np.where(better[..., None], np.roll(rgb, (dy, dx), axis=(0, 1)), best_rgb)
    take = empty & np.isfinite(best_d)
    dist[take] = best_d[take]
    rgb[take] = best_rgb[take]


def refine_mask(valid: np.ndarray, feather_px: int = 6) -> np.ndarray:
    """Where diffusion may change freely (1) vs keep the warped look (0), feathered."""
    free = (~valid).astype(np.uint8)
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    free = cv2.dilate(cv2.morphologyEx(free, cv2.MORPH_OPEN, k), k)
    soft = cv2.GaussianBlur(free.astype(np.float32), (0, 0), feather_px)
    return np.clip(np.maximum(soft, free), 0, 1)


def colour_lock(img: np.ndarray, ref: np.ndarray, amount: float = 0.7) -> np.ndarray:
    """Match LAB mean and spread to a reference look (Reinhard), blended by `amount`."""
    a = cv2.cvtColor(img, cv2.COLOR_RGB2LAB).astype(np.float32)
    b = cv2.cvtColor(cv2.resize(ref, (img.shape[1], img.shape[0])), cv2.COLOR_RGB2LAB).astype(np.float32)
    mu_a, sd_a = a.reshape(-1, 3).mean(0), a.reshape(-1, 3).std(0) + 1e-6
    mu_b, sd_b = b.reshape(-1, 3).mean(0), b.reshape(-1, 3).std(0) + 1e-6
    matched = (a - mu_a) / sd_a * sd_b + mu_b
    out = a + amount * (matched - a)
    return cv2.cvtColor(np.clip(out, 0, 255).astype(np.uint8), cv2.COLOR_LAB2RGB)


def warp_error(
    a_rgb: np.ndarray,
    a_depth: np.ndarray,
    a: Pose,
    b_rgb: np.ndarray,
    b_depth: np.ndarray,
    b: Pose,
    width: int = 512,
    height: int = 256,
) -> dict[str, float]:
    """How well look B agrees with look A carried into B's view: mean absolute RGB
    difference (0–255) over pixels both panos see, ignoring the camera rig below −55°.
    Lower = less flicker when walking from A to B."""
    warped, valid = warp_to(a_rgb, a_depth, a, b_depth, b, width, height)
    target = cv2.resize(b_rgb, (width, height), interpolation=cv2.INTER_AREA)
    lat = (0.5 - (np.arange(height) + 0.5) / height) * 180
    valid &= (lat > -55)[:, None]
    if valid.mean() < 0.05:
        return {"warpError": float("nan"), "overlap": float(valid.mean())}
    diff = np.abs(warped.astype(np.float32) - target.astype(np.float32)).mean(-1)
    return {"warpError": round(float(diff[valid].mean()), 2), "overlap": round(float(valid.mean()), 3)}
