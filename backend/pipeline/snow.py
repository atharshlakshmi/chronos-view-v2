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
"""

from __future__ import annotations

from typing import Any

import cv2
import numpy as np

SNOW_VERSION = "snow-on-photo-v1"
MAX_WIDTH = 4096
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


def snow_on_photo(
    photo: np.ndarray, look: np.ndarray, depth_m: np.ndarray | None = None
) -> tuple[np.ndarray, dict[str, Any]]:
    """The photo (H,W,3 uint8 RGB) with the look's snow and light; returns (rgb, stats)."""
    h, w = photo.shape[:2]
    if w > MAX_WIDTH:
        h, w = int(round(h * MAX_WIDTH / w)), MAX_WIDTH
        photo = cv2.resize(photo, (w, h), interpolation=cv2.INTER_AREA)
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
    if sky is not None:
        snow = np.maximum(snow, sky)

    guide = _lum(p)
    mask = np.clip(guided_filter(guide, snow.astype(np.float32), int(max(2, 1.5 * s_look)), 1e-3), 0, 1)
    if sky is not None:
        mask = np.maximum(mask, sky)  # the sky never shows the sunny photo
    out = graded * (1 - mask[..., None]) + lk * mask[..., None]
    rgb = np.clip(out * 255 + 0.5, 0, 255).astype(np.uint8)
    stats = {
        "finish": SNOW_VERSION,
        "finishWidth": w,
        "snowCover": round(float(mask.mean()), 3),
    }
    return rgb, stats
