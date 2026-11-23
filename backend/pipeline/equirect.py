"""Equirect <-> perspective resampling.

Pano camera frame (OpenSfM / Mapillary, same as the frontend shader): x right, y down,
z forward = image centre column. An equirect pixel at (u, v) in [0,1)² looks along

    lon = (u - 0.5) * 2π   (atan2(x, z))      lat = (0.5 - v) * π   (up positive, -asin(y))

A perspective view is described by its yaw (about the down axis, positive = to the right)
and pitch (up positive) in that frame.
"""

from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

# Columns of wrap-around padding so bilinear sampling is continuous across u = 0/1.
_PAD = 2


@dataclass(frozen=True)
class View:
    yaw_deg: float
    pitch_deg: float
    fov_deg: float
    size: int  # square, pixels

    @property
    def focal(self) -> float:
        return (self.size / 2) / np.tan(np.radians(self.fov_deg) / 2)

    def basis(self) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """(right, down, forward) unit vectors in the pano camera frame."""
        y, p = np.radians(self.yaw_deg), np.radians(self.pitch_deg)
        fwd = np.array([np.sin(y) * np.cos(p), -np.sin(p), np.cos(y) * np.cos(p)])
        right = np.array([np.cos(y), 0.0, -np.sin(y)])
        down = np.cross(fwd, right)
        return right, down, fwd


def directions_to_uv(d: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Unit-ish directions (..., 3) -> equirect (u, v) in [0,1)."""
    x, y, z = d[..., 0], d[..., 1], d[..., 2]
    n = np.sqrt(x * x + y * y + z * z)
    lon = np.arctan2(x, z)
    lat = -np.arcsin(np.clip(y / np.maximum(n, 1e-12), -1, 1))
    return (lon / (2 * np.pi) + 0.5) % 1.0, 0.5 - lat / np.pi


def equirect_directions(width: int, height: int) -> np.ndarray:
    """Unit direction (H, W, 3) at each equirect pixel centre."""
    u = (np.arange(width) + 0.5) / width
    v = (np.arange(height) + 0.5) / height
    lon = (u - 0.5) * 2 * np.pi
    lat = (0.5 - v) * np.pi
    lon, lat = np.meshgrid(lon, lat)
    return np.stack(
        [np.cos(lat) * np.sin(lon), -np.sin(lat), np.cos(lat) * np.cos(lon)], axis=-1
    )


def view_rays(view: View) -> tuple[np.ndarray, np.ndarray]:
    """Per-pixel ray directions (S, S, 3, not normalised, forward component 1) and the
    planar-to-radial factor |ray| for a perspective view."""
    s = view.size
    c = (s - 1) / 2
    xs = (np.arange(s) - c) / view.focal
    gx, gy = np.meshgrid(xs, xs)
    right, down, fwd = view.basis()
    rays = gx[..., None] * right + gy[..., None] * down + fwd
    return rays, np.sqrt(1 + gx * gx + gy * gy)


def _sample(img: np.ndarray, u: np.ndarray, v: np.ndarray, interp: int) -> np.ndarray:
    h, w = img.shape[:2]
    padded = np.concatenate([img[:, -_PAD:], img, img[:, :_PAD]], axis=1)
    mx = (u * w - 0.5 + _PAD).astype(np.float32)
    my = np.clip(v * h - 0.5, 0, h - 1).astype(np.float32)
    return cv2.remap(padded, mx, my, interp, borderMode=cv2.BORDER_REPLICATE)


def equirect_to_view(img: np.ndarray, view: View) -> np.ndarray:
    """Render a perspective view from an equirect image (H, W[, C])."""
    rays, _ = view_rays(view)
    u, v = directions_to_uv(rays)
    return _sample(img, u, v, cv2.INTER_LINEAR)


def project_to_view(d: np.ndarray, view: View) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Project directions (..., 3) into a view: pixel x, y and the forward component
    (cosine to the optical axis; <= 0 means behind the camera)."""
    right, down, fwd = view.basis()
    z = d @ fwd
    zs = np.where(z > 1e-6, z, 1.0)
    c = (view.size - 1) / 2
    return (d @ right) / zs * view.focal + c, (d @ down) / zs * view.focal + c, z


def sample_view(
    data: np.ndarray, d: np.ndarray, view: View
) -> tuple[np.ndarray, np.ndarray]:
    """Sample a per-view map at directions d. Returns (values, weight); weight is 0 outside
    the view and fades towards its border so overlapping views blend without seams."""
    px, py, z = project_to_view(d, view)
    s = view.size
    vals = cv2.remap(
        data.astype(np.float32),
        px.astype(np.float32),
        py.astype(np.float32),
        cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_REPLICATE,
    )
    # Distance to the nearest border as a fraction of the half-size: 1 at the centre.
    edge = np.minimum(np.minimum(px, s - 1 - px), np.minimum(py, s - 1 - py)) / (s / 2)
    w = np.clip(edge / 0.35, 0, 1) ** 2 * np.clip(z, 0, 1) ** 2
    w = np.where((z > 1e-3) & (edge > 0), w, 0.0)
    return vals, w
