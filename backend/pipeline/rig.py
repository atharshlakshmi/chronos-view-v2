"""Camera rig mask: the person, bike or car carrying the camera, seen below every pano.

The rig moves with the camera, so in a depth-warped walk step the next pano's rig would be
painted onto the street ahead (the depth model flattens it onto the ground). The viewer
gives masked pixels almost no weight there, so the other pano's street shows instead.

We segment a wide view straight down (SegFormer, ADE20K) and keep the rig-like classes
(person, bicycle, vehicles, bags) in components that reach the centre of that view, which
leaves pedestrians alone. Output: data/panos/<id>/rig.png, 8-bit greyscale in the equirect
layout (RIG_WIDTH × RIG_HEIGHT), 255 = rig, with soft edges.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import Protocol, runtime_checkable

import cv2
import numpy as np

from backend.pipeline.equirect import View, equirect_directions, equirect_to_view, sample_view

RIG_VERSION = "rig-v1"
RIG_WIDTH, RIG_HEIGHT = 512, 256
RIG_CLASSES = ("person", "bicycle", "minibike", "car", "truck", "van", "bus", "bag", "bottle", "signboard", "box")
DOWN_VIEW = View(0.0, -90.0, 140.0, 512)  # covers everything down from 20° below the horizon
CORE_DEG = 25.0  # a rig component must reach this close to straight down
THRESHOLD = 0.4  # summed probability of the rig classes


@runtime_checkable
class RigSegmenter(Protocol):
    """Probability (0..1, view size) that each pixel belongs to a rig-like class."""

    def rig_probability(self, images: Sequence[np.ndarray]) -> list[np.ndarray]: ...


def _core(view: View) -> np.ndarray:
    s = view.size
    yy, xx = np.mgrid[0:s, 0:s]
    ang = np.degrees(np.arctan(np.hypot(xx - (s - 1) / 2, yy - (s - 1) / 2) / view.focal))
    return ang < CORE_DEG


def rig_mask_from_probability(prob: np.ndarray, view: View = DOWN_VIEW) -> np.ndarray:
    """Rig probability in the down view -> equirect mask (RIG_HEIGHT, RIG_WIDTH), 0..1."""
    m = (prob > THRESHOLD).astype(np.uint8)
    n, cc = cv2.connectedComponents(m)
    hit = np.unique(cc[_core(view) & (m > 0)])
    keep = np.isin(cc, hit[hit > 0]).astype(np.uint8)
    # Grow a little (shadows, motion blur) and close the gaps between arms and body.
    keep = cv2.dilate(keep, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (25, 25)))
    keep = cv2.morphologyEx(keep, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (41, 41)))
    vals, w = sample_view(keep.astype(np.float32), equirect_directions(RIG_WIDTH, RIG_HEIGHT), view)
    mask = np.where(w > 0, vals, 0.0)
    mask = cv2.GaussianBlur(mask.astype(np.float32), (0, 0), 1.5)
    return np.clip(mask, 0.0, 1.0)


def compute_rig_mask(equirect_rgb: np.ndarray, segment: RigSegmenter) -> np.ndarray:
    view = equirect_to_view(equirect_rgb, DOWN_VIEW)
    (prob,) = segment.rig_probability([view])
    if prob.shape != (DOWN_VIEW.size, DOWN_VIEW.size):
        prob = cv2.resize(prob.astype(np.float32), (DOWN_VIEW.size, DOWN_VIEW.size))
    return rig_mask_from_probability(prob)


def save_rig_png(path: Path, mask: np.ndarray) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp.png")
    if not cv2.imwrite(str(tmp), np.round(np.clip(mask, 0, 1) * 255).astype(np.uint8)):
        raise OSError(f"Could not write {path}")
    tmp.replace(path)
