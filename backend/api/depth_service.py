"""Panoramic depth as a cached background job.

Result: data/panos/<id>/depth.png (see pipeline/depth.py for the format) plus depth.json
(provenance, cache key, stats). A result is reused while its pipeline/model version matches.
The same job writes rig.png, the camera rig mask (pipeline/rig.py); `ensure_rig` adds it to
depth computed before the mask existed.
The source image is the uploaded one, else data/panos/<id>/equirect.jpg (an Export).
"""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from backend.api.cache import cache_key, pano_dir, sha1_bytes, write_json_atomic
from backend.api.jobs import Job, JobCancelled, JobContext, JobQueue
from backend.eval.timing import TimingSink, timed
from backend.pipeline.depth import (
    DEPTH_PIPELINE_VERSION,
    OUT_HEIGHT,
    OUT_WIDTH,
    SKY_CM,
    Cancelled,
    DepthPredictor,
    SkySegmenter,
    compute_pano_depth,
    save_depth_png,
)
from backend.pipeline.rig import RIG_VERSION, RigSegmenter, compute_rig_mask, save_rig_png

MAX_INPUT_WIDTH = 2048  # views are 518 px over 100°: more input resolution adds nothing
Models = tuple[DepthPredictor, SkySegmenter | None]


class BadImage(ValueError):
    pass


def decode_equirect(data: bytes) -> np.ndarray:
    """JPEG/PNG bytes -> RGB uint8, downscaled to MAX_INPUT_WIDTH; must be roughly 2:1."""
    img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise BadImage("Could not decode the image")
    h, w = img.shape[:2]
    if not 1.9 <= w / h <= 2.1:
        raise BadImage(f"Not an equirect (aspect {w}x{h}, expected 2:1)")
    if w > MAX_INPUT_WIDTH:
        img = cv2.resize(img, (MAX_INPUT_WIDTH, MAX_INPUT_WIDTH // 2), interpolation=cv2.INTER_AREA)
    return cv2.cvtColor(img, cv2.COLOR_BGR2RGB)


class DepthService:
    def __init__(
        self,
        data_dir: Path,
        jobs: JobQueue,
        load_models: Callable[[], Models],
        model_version: str,
        timings: TimingSink | None = None,
    ) -> None:
        self.data_dir = data_dir
        self.jobs = jobs
        self._load_models = load_models
        self._models: Models | None = None
        self._models_lock = threading.Lock()
        self.model_version = model_version
        self.timings = timings

    @property
    def models_loaded(self) -> bool:
        return self._models is not None

    def paths(self, pano_id: str) -> tuple[Path, Path]:
        d = pano_dir(self.data_dir, pano_id)
        return d / "depth.png", d / "depth.json"

    def info(self, pano_id: str) -> dict[str, Any] | None:
        """Cached result for this pano if it exists and matches the current pipeline."""
        png, meta = self.paths(pano_id)
        if not png.exists() or not meta.exists():
            return None
        try:
            info = json.loads(meta.read_text())
        except (OSError, json.JSONDecodeError):
            return None
        if info.get("modelVersion") != self.model_version:
            return None
        return info

    def request(self, pano_id: str, image: bytes | None, force: bool = False) -> tuple[Job | None, dict[str, Any] | None]:
        """(None, info) when cached; else (job, None). Raises BadImage / FileNotFoundError."""
        if not force:
            info = self.info(pano_id)
            if info is not None:
                return None, info
        if image is None:
            stored = pano_dir(self.data_dir, pano_id) / "equirect.jpg"
            if not stored.exists():
                raise FileNotFoundError(f"No image for {pano_id}: upload one or Export the pano first")
            image = stored.read_bytes()
        rgb = decode_equirect(image)  # validate before queueing
        image_sha1 = sha1_bytes(image)
        job = self.jobs.submit(
            "depth", f"depth:{pano_id}", lambda ctx: self._run(ctx, pano_id, rgb, image_sha1)
        )
        return job, None

    def _models_ready(self, ctx: JobContext) -> Models:
        with self._models_lock:
            if self._models is None:
                ctx.progress(0.01, "loading depth model (first run downloads it)")
                with timed("depth.model_load", self.timings):
                    self._models = self._load_models()
            return self._models

    def _run(self, ctx: JobContext, pano_id: str, rgb: np.ndarray, image_sha1: str) -> dict[str, Any]:
        return self.compute(ctx, pano_id, rgb, image_sha1)

    def compute(
        self,
        ctx: JobContext,
        pano_id: str,
        rgb: np.ndarray,
        image_sha1: str,
        progress: Callable[[float, str], None] | None = None,
    ) -> dict[str, Any]:
        """Compute and store depth now, inside an already running job (e.g. a look)."""
        predict, sky = self._models_ready(ctx)
        try:
            with timed("depth.pano", self.timings, panoId=pano_id) as t:
                result = compute_pano_depth(
                    rgb, predict, sky, progress=progress or ctx.progress, cancelled=ctx.cancelled
                )
        except Cancelled as err:
            raise JobCancelled() from err
        ctx.raise_if_cancelled()
        png, meta = self.paths(pano_id)
        save_depth_png(png, result.depth_m)
        rig = self._save_rig(pano_id, rgb, sky)
        info = {
            "panoId": pano_id,
            "url": f"/panos/{pano_id}/depth.png",
            "width": OUT_WIDTH,
            "height": OUT_HEIGHT,
            "units": "cm",
            "skyValue": SKY_CM,
            "modelVersion": self.model_version,
            "pipeline": DEPTH_PIPELINE_VERSION,
            "imageSha1": image_sha1,
            "cacheKey": cache_key(image_sha1, "depth", {"w": OUT_WIDTH}, self.model_version),
            "stats": result.stats,
            "seconds": round(t.seconds, 3),
            "createdAt": time.time(),
        }
        if rig:
            info["rig"] = rig
        write_json_atomic(meta, info)
        return info

    def _save_rig(self, pano_id: str, rgb: np.ndarray, segment: object) -> dict[str, Any] | None:
        """Camera rig mask next to the depth; None when the segmenter can't find rigs."""
        if not isinstance(segment, RigSegmenter):
            return None
        mask = compute_rig_mask(rgb, segment)
        save_rig_png(pano_dir(self.data_dir, pano_id) / "rig.png", mask)
        return {"url": f"/panos/{pano_id}/rig.png", "version": RIG_VERSION, "fraction": round(float((mask > 0.5).mean()), 4)}

    def rig_path(self, pano_id: str) -> Path:
        return pano_dir(self.data_dir, pano_id) / "rig.png"

    def ensure_rig(self, pano_id: str, image: bytes | None) -> dict[str, Any] | None:
        """Add the rig mask to existing depth (synchronous; scripts). None if there is no depth."""
        info = self.info(pano_id)
        if info is None:
            return None
        if (info.get("rig") or {}).get("version") == RIG_VERSION and self.rig_path(pano_id).exists():
            return info
        if image is None:
            image = (pano_dir(self.data_dir, pano_id) / "equirect.jpg").read_bytes()
        _, sky = self._models_ready(_NoJob())
        rig = self._save_rig(pano_id, decode_equirect(image), sky)
        if rig:
            info["rig"] = rig
            write_json_atomic(self.paths(pano_id)[1], info)
        return info


class _NoJob:
    """Stands in for a job context when a script calls the service directly."""

    def progress(self, fraction: float, message: str = "") -> None:
        pass
