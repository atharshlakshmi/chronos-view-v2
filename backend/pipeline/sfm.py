"""Mapillary's own reconstruction (Stage 6c A1): the `sfm_cluster` of an image.

The Graph API field `sfm_cluster.url` serves a zlib-compressed OpenSfM reconstruction list:
`shots` (camera poses: Rodrigues `rotation` world→camera and `translation`, camera x right,
y down, z forward, as `computed_rotation`), `points` (3D points with colour) and
`reference_lla`, the origin of its topocentric frame (x east, y north, z up, metres).
Shot keys are not the numeric image IDs; a stop is matched to its shot by capture time.
"""

from __future__ import annotations

import json
import math
import zlib
from dataclasses import dataclass

import numpy as np

from backend.pipeline.consistency import Pose, rodrigues
from backend.pipeline.geo import EARTH_RADIUS_M


@dataclass(frozen=True)
class Shot:
    key: str
    capture_time: float  # seconds
    world_to_cam: np.ndarray  # (3, 3), reconstruction frame
    centre: np.ndarray  # (3,) reconstruction frame


@dataclass(frozen=True)
class Reconstruction:
    reference: tuple[float, float, float]  # lat, lng, altitude
    shots: dict[str, Shot]
    points: np.ndarray  # (N, 3) reconstruction frame
    colours: np.ndarray  # (N, 3) uint8

    def shot_at(self, capture_time_s: float, tolerance_s: float = 0.6) -> Shot | None:
        best = min(self.shots.values(), key=lambda s: abs(s.capture_time - capture_time_s), default=None)
        return best if best and abs(best.capture_time - capture_time_s) <= tolerance_s else None

    def to_route_frame(self, origin: tuple[float, float]) -> np.ndarray:
        """Offset that moves reconstruction coordinates into the route's ENU frame (origin =
        first stop, as `consistency.stop_pose`), z unchanged."""
        lat0, lng0 = origin
        lat_r, lng_r, _ = self.reference
        lat_mid = math.radians((lat0 + lat_r) / 2)
        dx = math.radians(lng_r - lng0) * EARTH_RADIUS_M * math.cos(lat_mid)
        dy = math.radians(lat_r - lat0) * EARTH_RADIUS_M
        return np.array([dx, dy, 0.0])

    def pose(self, shot: Shot, origin: tuple[float, float], ground_z: float = 0.0) -> Pose:
        """The shot as a route pose; `ground_z` is subtracted so z is height above a datum."""
        return Pose(shot.centre + self.to_route_frame(origin) - [0, 0, ground_z], shot.world_to_cam)


def parse_reconstruction(blob: bytes) -> list[Reconstruction]:
    data = json.loads(zlib.decompress(blob))
    out = []
    for r in data if isinstance(data, list) else [data]:
        ref = r.get("reference_lla") or {}
        shots = {}
        for key, s in (r.get("shots") or {}).items():
            rot = rodrigues(s["rotation"])
            t = np.asarray(s["translation"], np.float64)
            shots[key] = Shot(key, float(s.get("capture_time", 0.0)), rot, -rot.T @ t)
        pts = r.get("points") or {}
        coords = np.array([p["coordinates"] for p in pts.values()], np.float64).reshape(-1, 3)
        colours = np.array([p.get("color", (0, 0, 0)) for p in pts.values()], np.float64).reshape(-1, 3)
        out.append(
            Reconstruction(
                (float(ref.get("latitude", 0)), float(ref.get("longitude", 0)), float(ref.get("altitude", 0))),
                shots,
                coords,
                np.clip(colours, 0, 255).astype(np.uint8),
            )
        )
    return out
