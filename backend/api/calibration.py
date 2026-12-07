"""Depth calibration against Mapillary's reconstruction, as used by the depth job (Stage 6c A2).

`SfmCalibrator(pano_id, depth_m, rig)` returns the calibrated depth and its stats, or None
depth and the reason it was skipped (no token, offline, no reconstruction, too few points).
It never raises: the raw depth is always a valid fallback. Clusters are cached in
data/eval/sfm/ (see `mapillary.sfm_cluster`) and parsed once per process.
"""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Any, Protocol

import numpy as np

from backend.api.mapillary import NoToken, sfm_cluster
from backend.pipeline.calibrate import CALIBRATION_VERSION, calibrate_depth
from backend.pipeline.sfm import Reconstruction, parse_reconstruction

Outcome = tuple[np.ndarray | None, dict[str, Any]]


class Calibrator(Protocol):
    def __call__(self, pano_id: str, depth_m: np.ndarray, rig: np.ndarray | None) -> Outcome: ...


class SfmCalibrator:
    def __init__(self, data_dir: Path) -> None:
        self.cache = data_dir / "eval" / "sfm"
        self._recs: dict[str, Reconstruction] = {}
        self._lock = threading.Lock()

    def _reconstruction(self, cid: str, blob: bytes) -> Reconstruction:
        with self._lock:
            if cid not in self._recs:
                self._recs[cid] = max(parse_reconstruction(blob), key=lambda r: len(r.shots))
            return self._recs[cid]

    def __call__(self, pano_id: str, depth_m: np.ndarray, rig: np.ndarray | None) -> Outcome:
        def skipped(reason: str) -> Outcome:
            return None, {"version": CALIBRATION_VERSION, "skipped": reason}

        try:
            cluster = sfm_cluster(pano_id, self.cache)
        except NoToken:
            return skipped("no Mapillary token")
        except OSError as err:  # offline, HTTP errors
            return skipped(f"could not fetch the reconstruction ({type(err).__name__})")
        except (KeyError, ValueError, TypeError) as err:  # an unexpected Graph API reply
            return skipped(f"unexpected reconstruction reply ({type(err).__name__})")
        if cluster is None:
            return skipped("Mapillary has no reconstruction for this image")
        rec = self._reconstruction(cluster.id, cluster.blob)
        shot = rec.shot_at(cluster.captured_at_ms / 1000)
        if shot is None:
            return skipped("image not found in its reconstruction")
        cal = calibrate_depth(depth_m, rec.pose(shot, rec.reference[:2]), rec.points, rig)
        if cal is None:
            return skipped("too few reconstruction points in view")
        return cal.depth, {**cal.stats, "cluster": cluster.id}
