"""SfM-calibrated depth (Stage 6c A2): fit a pano's monocular depth to the 3D points of
Mapillary's reconstruction, so neighbouring panos agree with each other and with the poses.

Model, in log space (log d_sfm = log d_mono + c):
- global: c = β · [1, log d, sin lat, cos lon, sin lon, cos 2lon, sin 2lon] (pixel lon/lat in
  the camera frame), fitted with Huber IRLS. The log d term handles depth that is squashed
  more with distance; the direction terms handle a tilted or lopsided estimate.
- ground prior: ground pixels of our depth (calibrated to DEFAULT_CAMERA_HEIGHT_M) are pulled
  to the reconstruction's own camera height.
- local: inlier residuals smoothed over LOCAL_SIGMA_DEG (normalised convolution, wraps
  horizontally), used in proportion to how many points support them.
Points are filtered first: inside MIN–MAX distance, not on the rig, not far below the ground
(bad matches across water), and only the nearest point per CELL_PX cell (hidden points).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import cv2
import numpy as np

from backend.pipeline.consistency import Pose
from backend.pipeline.depth import DEFAULT_CAMERA_HEIGHT_M, SKY_M
from backend.pipeline.equirect import directions_to_uv

CALIBRATION_VERSION = "sfm-cal-v1"
MIN_M, MAX_M = 1.5, 80.0
CELL_PX = 8  # at 1024 px wide
RIG_LAT = -60.0
BELOW_GROUND_M = 1.0
HUBER = 0.1
LOCAL_SIGMA_DEG = 4.0
LOCAL_SUPPORT = 3.0  # points per sigma-disc for full local weight
INLIER = 0.35
MIN_POINTS = 150
CLAMP = (0.4, 3.0)


@dataclass(frozen=True)
class Calibration:
    depth: np.ndarray  # calibrated depth, metres, sky unchanged
    stats: dict[str, Any]


def _lonlat(row: np.ndarray, col: np.ndarray, width: int, height: int) -> tuple[np.ndarray, np.ndarray]:
    lon = ((col + 0.5) / width - 0.5) * 2 * np.pi
    lat = (0.5 - (row + 0.5) / height) * np.pi
    return lon, lat


def _features(log_d: np.ndarray, lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
    return np.stack(
        [np.ones_like(log_d), log_d, np.sin(lat), np.cos(lon), np.sin(lon), np.cos(2 * lon), np.sin(2 * lon)], axis=-1
    )


def _huber_fit(x: np.ndarray, y: np.ndarray, w: np.ndarray, iters: int = 12) -> np.ndarray:
    ridge = np.eye(x.shape[1]) * 1e-3
    ridge[0, 0] = 0
    beta = np.zeros(x.shape[1])
    for _ in range(iters):
        r = y - x @ beta
        rw = w * np.where(np.abs(r) <= HUBER, 1.0, HUBER / np.maximum(np.abs(r), 1e-9))
        xw = x * rw[:, None]
        beta = np.linalg.solve(x.T @ xw + ridge * rw.sum(), xw.T @ y)
    return beta


def camera_height(points: np.ndarray, pose: Pose, radius_m: float = 8.0) -> float | None:
    """Height of the camera above the reconstruction's ground: median drop of the points
    within `radius_m` horizontally that lie 1–6 m below the camera."""
    rel = points - pose.position
    near = (np.linalg.norm(rel[:, :2], axis=-1) < radius_m) & (rel[:, 2] < -1.0) & (rel[:, 2] > -6.0)
    return float(np.median(-rel[near, 2])) if near.sum() >= 20 else None


def visible_points(
    points: np.ndarray,
    pose: Pose,
    width: int,
    height: int,
    rig: np.ndarray | None = None,
    ground_m: float | None = None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """(row, col, distance) of the points this pano plausibly sees."""
    rel = points - pose.position
    q = rel @ pose.world_to_cam.T
    dist = np.linalg.norm(q, axis=-1)
    u, v = directions_to_uv(q)
    col = np.minimum((u * width).astype(np.int64), width - 1)
    row = np.minimum((v * height).astype(np.int64), height - 1)
    lat = (0.5 - (row + 0.5) / height) * 180
    ok = (dist > MIN_M) & (dist < MAX_M) & (lat > RIG_LAT)
    if ground_m is not None:
        ok &= rel[:, 2] > -(ground_m + BELOW_GROUND_M)
    if rig is not None:
        ok &= ~rig[row, col]
    idx = np.flatnonzero(ok)
    cell_w = max(1, CELL_PX * width // 1024)
    cell = (row[idx] // cell_w) * (width // cell_w + 1) + col[idx] // cell_w
    order = np.argsort(dist[idx], kind="stable")
    _, first = np.unique(cell[order], return_index=True)
    keep = idx[order[first]]
    return row[keep], col[keep], dist[keep]


def _blur_wrapped(img: np.ndarray, sigma_px: float) -> np.ndarray:
    pad = int(3 * sigma_px) + 1
    padded = np.concatenate([img[:, -pad:], img, img[:, :pad]], axis=1)
    out = cv2.GaussianBlur(padded, (0, 0), sigma_px, borderType=cv2.BORDER_REFLECT)
    return out[:, pad:-pad]


def calibrate_depth(
    depth_m: np.ndarray,
    pose: Pose,
    points: np.ndarray,
    rig: np.ndarray | None = None,
    local: bool = True,
) -> Calibration | None:
    """Calibrated depth, or None when the pano sees too few points to trust a fit."""
    h, w = depth_m.shape
    sky = depth_m >= SKY_M * 0.99
    rig_mask = None
    if rig is not None:
        rig_mask = cv2.resize(rig.astype(np.uint8), (w, h), interpolation=cv2.INTER_NEAREST) > 0
    ground = camera_height(points, pose)
    row, col, dist = visible_points(points, pose, w, h, rig_mask, ground)
    d_mono = depth_m[row, col]
    solid = d_mono < SKY_M * 0.99
    row, col, dist, d_mono = row[solid], col[solid], dist[solid], d_mono[solid]
    if len(dist) < MIN_POINTS:
        return None
    lon, lat = _lonlat(row, col, w, h)
    y = np.log(dist / d_mono)
    x = _features(np.log(d_mono), lon, lat)
    wts = np.ones(len(y))

    # Ground prior: our ground pixels (a plane DEFAULT_CAMERA_HEIGHT_M down) → the
    # reconstruction's camera height, i.e. a ratio of ground / default along each ray.
    rows_all, cols_all = np.mgrid[0:h, 0:w]
    lon_all, lat_all = _lonlat(rows_all, cols_all, w, h)
    n_prior = 0
    if ground is not None:
        drop = depth_m * np.sin(-lat_all)
        on_ground = (~sky) & (lat_all < np.radians(-15)) & (lat_all > np.radians(RIG_LAT)) & (
            np.abs(drop - DEFAULT_CAMERA_HEIGHT_M) < 0.25
        )
        if rig_mask is not None:
            on_ground &= ~rig_mask
        gr, gc = np.nonzero(on_ground[:: CELL_PX * 2, :: CELL_PX * 2])
        gr, gc = gr * CELL_PX * 2, gc * CELL_PX * 2
        n_prior = len(gr)
        if n_prior:
            glon, glat = _lonlat(gr, gc, w, h)
            x = np.concatenate([x, _features(np.log(depth_m[gr, gc]), glon, glat)])
            y = np.concatenate([y, np.full(n_prior, np.log(ground / DEFAULT_CAMERA_HEIGHT_M))])
            wts = np.concatenate([wts, np.full(n_prior, 0.5)])

    beta = _huber_fit(x, y, wts)
    n_pts = len(dist)
    resid = y[:n_pts] - x[:n_pts] @ beta
    log_all = np.log(np.maximum(depth_m, 1e-3))
    corr = (_features(log_all, lon_all, lat_all) @ beta).astype(np.float32)

    support = np.zeros((h, w), np.float32)
    if local:
        inl = np.abs(resid) < INLIER
        num = np.zeros((h, w), np.float32)
        den = np.zeros((h, w), np.float32)
        np.add.at(num, (row[inl], col[inl]), resid[inl])
        np.add.at(den, (row[inl], col[inl]), 1.0)
        sigma_px = LOCAL_SIGMA_DEG / 360 * w
        num_b, den_b = _blur_wrapped(num, sigma_px), _blur_wrapped(den, sigma_px)
        density = den_b * (2 * np.pi * sigma_px**2)  # points within about one sigma-disc
        support = density / (density + LOCAL_SUPPORT)
        corr += np.where(den_b > 1e-6, num_b / np.maximum(den_b, 1e-6), 0) * support

    factor = np.clip(np.exp(corr), *CLAMP)
    out = np.where(sky, depth_m, depth_m * factor).astype(np.float32)
    after = y[:n_pts] - np.log(factor[row, col])
    stats = {
        "version": CALIBRATION_VERSION,
        "points": int(n_pts),
        "groundPrior": n_prior,
        "cameraHeightM": None if ground is None else round(ground, 2),
        "beta": [round(float(b), 4) for b in beta],
        "medianFactor": round(float(np.median(factor[~sky])), 3),
        "residualBefore": round(float(np.median(np.abs(y[:n_pts]))), 3),
        "residualAfter": round(float(np.median(np.abs(after))), 3),
        "local": local,
    }
    return Calibration(out, stats)
