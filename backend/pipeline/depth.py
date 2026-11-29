"""Panoramic metric depth from Depth Anything V2 (Metric, outdoor).

The model only sees perspective images, so we render 10 views from the equirect (8 around
the horizon plus straight up and down), predict planar depth for each, convert it to
distance along the ray, align the views' scales on their overlaps (in log space), and
blend them back into one equirect depth map. Blending in direction space makes the
left/right seam and the poles continuous by construction.

Output format (data/panos/<id>/depth.png): 16-bit greyscale, same layout as the equirect,
value = distance from the camera in centimetres. SKY_CM marks sky / beyond the model's range.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Protocol

import cv2
import numpy as np

from backend.pipeline.equirect import View, equirect_directions, equirect_to_view, sample_view, view_rays

DEPTH_PIPELINE_VERSION = "depth-v1"
DEFAULT_MODEL_ID = "depth-anything/Depth-Anything-V2-Metric-Outdoor-Base-hf"

OUT_WIDTH, OUT_HEIGHT = 1024, 512
SKY_CM = 65000  # 650 m; anything this far moves < 0.5° over a 5 m step
SKY_M = SKY_CM / 100
MIN_M = 0.3
VIEW_SIZE = 518  # the model's native input (37 × 14 px patches)
DEFAULT_CAMERA_HEIGHT_M = 2.2  # same as the frontend proxy scene (viewMath.DEFAULT_PROXY)
DEFAULT_SKY_MODEL_ID = "nvidia/segformer-b2-finetuned-ade-512-512"

VIEWS: tuple[View, ...] = (
    *(View(yaw, 0.0, 100.0, VIEW_SIZE) for yaw in range(0, 360, 45)),
    View(0.0, 90.0, 110.0, VIEW_SIZE),
    View(0.0, -90.0, 110.0, VIEW_SIZE),
)
N_HORIZONTAL = 8


class DepthPredictor(Protocol):
    """Planar metric depth (metres) for RGB uint8 images; injectable for tests."""

    max_depth: float

    def __call__(self, images: Sequence[np.ndarray]) -> list[np.ndarray]: ...


class SkySegmenter(Protocol):
    """Boolean sky mask per RGB uint8 image; injectable for tests."""

    def __call__(self, images: Sequence[np.ndarray]) -> list[np.ndarray]: ...


class Cancelled(Exception):
    pass


@dataclass
class DepthResult:
    depth_m: np.ndarray  # (OUT_HEIGHT, OUT_WIDTH) float32, SKY_M for sky
    stats: dict[str, float] = field(default_factory=dict)


def _align_scales(
    logs: list[np.ndarray], weights: list[np.ndarray], valid: list[np.ndarray]
) -> np.ndarray:
    """Per-view log-scale offsets s_i so that log D_i + s_i agree on overlaps.

    Least squares over pairwise median differences, weighted by overlap size, with the
    mean offset of the horizontal views pinned to 0 (keeps the model's metric scale)."""
    n = len(logs)
    rows, rhs, wts = [], [], []
    for i in range(n):
        for j in range(i + 1, n):
            both = valid[i] & valid[j] & (weights[i] > 0.05) & (weights[j] > 0.05)
            cnt = int(both.sum())
            if cnt < 50:
                continue
            m = float(np.median(logs[i][both] - logs[j][both]))
            row = np.zeros(n)
            row[i], row[j] = 1.0, -1.0
            rows.append(row)
            rhs.append(-m)
            wts.append(np.sqrt(cnt))
    gauge = np.zeros(n)
    gauge[:N_HORIZONTAL] = 1.0 / N_HORIZONTAL
    rows.append(gauge)
    rhs.append(0.0)
    wts.append(10.0 * max(wts, default=1.0))  # pin the gauge firmly
    a = np.array(rows) * np.array(wts)[:, None]
    b = np.array(rhs) * np.array(wts)
    s, *_ = np.linalg.lstsq(a, b, rcond=None)
    return s


def _camera_height(depth: np.ndarray, valid: np.ndarray) -> float | None:
    """Camera height implied by the ground 20–50° below the horizon (robust median)."""
    h = depth.shape[0]
    lat = (0.5 - (np.arange(h) + 0.5) / h) * 180
    rows = (lat < -20) & (lat > -50)
    sin = np.sin(np.radians(-lat[rows]))[:, None]
    heights = (depth[rows] * sin)[valid[rows]]
    return float(np.median(heights)) if heights.size > 100 else None


def compute_pano_depth(
    equirect_rgb: np.ndarray,
    predict: DepthPredictor,
    sky: SkySegmenter | None = None,
    progress: Callable[[float, str], None] = lambda f, msg: None,
    cancelled: Callable[[], bool] = lambda: False,
    batch: int = 5,
    camera_height_m: float | None = DEFAULT_CAMERA_HEIGHT_M,
) -> DepthResult:
    """Equirect RGB (H, W, 3) uint8 -> metric distance per equirect pixel.

    `sky` masks sky per view (else: model depth near its maximum counts as sky, which misses
    a lot). `camera_height_m` rescales the result so the ground lies that far below the
    camera: the metric model's absolute scale is unreliable on these wide views (~2.5× too
    far on Helsinki panos), while walking uses metric SfM offsets. None keeps the model scale.
    """
    sky_threshold = 0.9 * predict.max_depth
    views = list(VIEWS)
    radial: list[np.ndarray] = []
    skies: list[np.ndarray] = []
    for k in range(0, len(views), batch):
        if cancelled():
            raise Cancelled()
        chunk = views[k : k + batch]
        progress(0.05 + 0.75 * k / len(views), f"depth views {k + 1}-{k + len(chunk)}/{len(views)}")
        images = [equirect_to_view(equirect_rgb, v) for v in chunk]
        masks = sky(images) if sky else [None] * len(chunk)
        for v, planar, mask in zip(chunk, predict(images), masks):
            if planar.shape != (v.size, v.size):
                planar = cv2.resize(planar, (v.size, v.size), interpolation=cv2.INTER_LINEAR)
            _, factor = view_rays(v)
            skies.append(mask if mask is not None else planar >= sky_threshold)
            radial.append(np.maximum(planar * factor, MIN_M).astype(np.float32))

    if cancelled():
        raise Cancelled()
    progress(0.82, "aligning views")
    # Align scales on a coarse grid (fast), then blend at full output resolution.
    coarse = equirect_directions(256, 128)
    logs, ws, valids = [], [], []
    for v, r, s in zip(views, radial, skies):
        vals, w = sample_view(np.log(r), coarse, v)
        sk, _ = sample_view(s.astype(np.float32), coarse, v)
        logs.append(vals)
        ws.append(w)
        valids.append((w > 0) & (sk < 0.5))
    offsets = _align_scales(logs, ws, valids)

    progress(0.9, "blending")
    dirs = equirect_directions(OUT_WIDTH, OUT_HEIGHT)
    acc = np.zeros((OUT_HEIGHT, OUT_WIDTH), np.float64)
    wsum = np.zeros_like(acc)
    sky_w = np.zeros_like(acc)
    any_w = np.zeros_like(acc)
    for v, r, s, off in zip(views, radial, skies, offsets):
        vals, w = sample_view(np.log(r) + off, dirs, v)
        sk, _ = sample_view(s.astype(np.float32), dirs, v)
        ground = w * (sk < 0.5)
        acc += vals * ground
        wsum += ground
        sky_w += w * (sk >= 0.5)
        any_w += w
    is_sky = (sky_w > 0.5 * np.maximum(any_w, 1e-9)) | (wsum < 1e-6)
    depth = np.exp(acc / np.maximum(wsum, 1e-9))

    raw_height = _camera_height(depth, ~is_sky)
    scale = 1.0
    if camera_height_m and raw_height and 0.3 < raw_height < 40:
        scale = camera_height_m / raw_height
    depth = np.where(is_sky, SKY_M, depth * scale)
    depth = np.clip(depth, MIN_M, SKY_M).astype(np.float32)
    # Light median filter: removes single-pixel speckle without softening edges.
    depth = cv2.medianBlur(depth, 3)

    stats = {
        "sky_fraction": float(is_sky.mean()),
        "median_m": float(np.median(depth[~is_sky])) if (~is_sky).any() else 0.0,
        "model_camera_height_m": raw_height or 0.0,
        "scale": float(scale),
        "view_log_offsets": [round(float(o), 4) for o in offsets],
    }
    progress(1.0, "done")
    return DepthResult(depth, stats)


def save_depth_png(path: Path, depth_m: np.ndarray) -> None:
    cm = np.clip(np.round(depth_m * 100), 1, SKY_CM).astype(np.uint16)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp.png")
    if not cv2.imwrite(str(tmp), cm):
        raise OSError(f"Could not write {path}")
    tmp.replace(path)


def load_depth_png(path: Path) -> np.ndarray:
    cm = cv2.imread(str(path), cv2.IMREAD_UNCHANGED)
    if cm is None or cm.dtype != np.uint16:
        raise ValueError(f"{path} is not a 16-bit depth PNG")
    return cm.astype(np.float32) / 100


class HfDepthModel:
    """Depth Anything V2 via transformers, loaded once and kept on the device."""

    def __init__(self, model_id: str, device: "torch.device") -> None:  # noqa: F821
        import torch
        from transformers import AutoImageProcessor, AutoModelForDepthEstimation

        self.model_id = model_id
        self.device = device
        self.processor = AutoImageProcessor.from_pretrained(model_id)
        self.model = AutoModelForDepthEstimation.from_pretrained(model_id).to(device).eval()
        self.max_depth = float(getattr(self.model.config, "max_depth", 80.0) or 80.0)
        self._torch = torch

    def __call__(self, images: Sequence[np.ndarray]) -> list[np.ndarray]:
        torch = self._torch
        inputs = self.processor(images=list(images), return_tensors="pt").to(self.device)
        with torch.inference_mode():
            pred = self.model(**inputs).predicted_depth  # (B, h, w), metres
        h, w = images[0].shape[:2]
        pred = torch.nn.functional.interpolate(
            pred[:, None].float(), size=(h, w), mode="bilinear", align_corners=False
        )[:, 0]
        return [p for p in pred.cpu().numpy()]


class HfSkySegmenter:
    """SegFormer (ADE20K) sky class, thresholded at 0.5. Also finds the camera rig (rig.py)."""

    def __init__(self, model_id: str, device: "torch.device") -> None:  # noqa: F821
        import torch
        from transformers import AutoImageProcessor, SegformerForSemanticSegmentation

        self.model_id = model_id
        self.device = device
        self.processor = AutoImageProcessor.from_pretrained(model_id)
        self.model = SegformerForSemanticSegmentation.from_pretrained(model_id).to(device).eval()
        labels = {v.lower(): int(k) for k, v in self.model.config.id2label.items()}
        self.sky_id = labels["sky"]
        from backend.pipeline.rig import RIG_CLASSES

        self.rig_ids = [labels[n] for n in RIG_CLASSES if n in labels]
        self._torch = torch

    def _probabilities(self, images: Sequence[np.ndarray]) -> "torch.Tensor":  # noqa: F821
        torch = self._torch
        inputs = self.processor(images=list(images), return_tensors="pt").to(self.device)
        with torch.inference_mode():
            logits = self.model(**inputs).logits  # (B, C, h/4, w/4)
        h, w = images[0].shape[:2]
        logits = torch.nn.functional.interpolate(
            logits.float(), size=(h, w), mode="bilinear", align_corners=False
        )
        return logits.softmax(dim=1)

    def __call__(self, images: Sequence[np.ndarray]) -> list[np.ndarray]:
        prob = self._probabilities(images)[:, self.sky_id]
        return [m for m in (prob > 0.5).cpu().numpy()]

    def rig_probability(self, images: Sequence[np.ndarray]) -> list[np.ndarray]:
        prob = self._probabilities(images)[:, self.rig_ids].sum(dim=1)
        return [p for p in prob.cpu().numpy()]
