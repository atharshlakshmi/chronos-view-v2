"""SfM depth calibration (Stage 6c A2): the fit on a synthetic street, the reconstruction
parser, and the depth service with a fake calibrator (no network)."""

from __future__ import annotations

import json
import zlib
from pathlib import Path

import cv2
import numpy as np

from backend.api.depth_service import DepthService
from backend.api.jobs import JobQueue
from backend.pipeline.calibrate import CALIBRATION_VERSION, calibrate_depth, camera_height
from backend.pipeline.consistency import Pose, world_to_cam
from backend.pipeline.depth import SKY_M, load_depth_png, save_depth_png
from backend.pipeline.equirect import equirect_directions
from backend.pipeline.sfm import parse_reconstruction

W, H = 512, 256


def street(pose: Pose, half: float = 14.0) -> np.ndarray:
    """True distances from `pose`: facades at ±half m east/west and north/south, ground 2.2 m down."""
    dirs = equirect_directions(W, H) @ pose.world_to_cam
    o = pose.position
    t = np.full((H, W), np.inf)
    for axis in (0, 1):
        for wall in (-half, half):
            with np.errstate(divide="ignore", invalid="ignore"):
                tw = (wall - o[axis]) / dirs[..., axis]
            z = o[2] + tw * dirs[..., 2]
            t = np.where((tw > 0) & (z < 12) & (tw < t), tw, t)
    with np.errstate(divide="ignore", invalid="ignore"):
        tg = (-2.2 - o[2]) / dirs[..., 2]
    t = np.where((tg > 0) & (tg < t), tg, t)
    return np.where(np.isfinite(t), t, SKY_M).astype(np.float32)


def points_from(depth: np.ndarray, pose: Pose, step: int = 3) -> np.ndarray:
    pts = pose.position + (equirect_directions(W, H) @ pose.world_to_cam) * depth[..., None]
    keep = depth[::step, ::step] < SKY_M * 0.99
    return pts[::step, ::step][keep]


def test_calibration_undoes_distance_squash() -> None:
    pose = Pose(np.zeros(3), world_to_cam(30, None))
    truth = street(pose)
    sky = truth >= SKY_M * 0.99
    # Monocular depth like ours: right near the ground plane, squashed with distance.
    mono = np.where(sky, SKY_M, 2.2 * (truth / 2.2) ** 0.7).astype(np.float32)
    pts = points_from(truth, pose)
    assert abs((camera_height(pts, pose) or 0) - 2.2) < 0.1
    cal = calibrate_depth(mono, pose, pts)
    assert cal is not None
    solid = ~sky
    before = np.median(np.abs(np.log(mono[solid] / truth[solid])))
    after = np.median(np.abs(np.log(cal.depth[solid] / truth[solid])))
    assert before > 0.2 and after < 0.05, (before, after)
    assert np.all(cal.depth[sky] == SKY_M)
    assert cal.stats["version"] == CALIBRATION_VERSION and cal.stats["residualAfter"] < cal.stats["residualBefore"]

    # Points far below the ground (bad matches) are ignored.
    junk = pts[:400] - [0, 0, 12.0]
    noisy = calibrate_depth(mono, pose, np.concatenate([pts, junk]))
    assert noisy is not None
    assert np.median(np.abs(np.log(noisy.depth[solid] / truth[solid]))) < 0.06

    # Too few points: no calibration.
    assert calibrate_depth(mono, pose, pts[:20]) is None


def test_parse_reconstruction_and_shot_lookup() -> None:
    rot = [0.1, -0.2, 0.3]
    data = [
        {
            "reference_lla": {"latitude": 60.0, "longitude": 25.0, "altitude": 0.0},
            "shots": {"k1": {"rotation": rot, "translation": [1.0, 2.0, 3.0], "capture_time": 100.0}},
            "points": {"1": {"coordinates": [4.0, 5.0, 6.0], "color": [10, 20, 30]}},
        }
    ]
    (rec,) = parse_reconstruction(zlib.compress(json.dumps(data).encode()))
    shot = rec.shot_at(100.3)
    assert shot is not None and rec.shot_at(105) is None
    # Camera centre: R c + t = 0.
    assert np.allclose(shot.world_to_cam @ shot.centre + [1, 2, 3], 0, atol=1e-9)
    assert rec.points.shape == (1, 3) and tuple(rec.colours[0]) == (10, 20, 30)
    assert np.allclose(rec.to_route_frame((60.0, 25.0)), 0)


class FlatModel:
    max_depth = 80.0

    def __call__(self, images):  # noqa: ANN001, ANN204
        return [np.full(i.shape[:2], 10.0, np.float32) for i in images]


def _jpeg() -> bytes:
    img = np.random.default_rng(0).integers(0, 255, (256, 512, 3), dtype=np.uint8)
    return cv2.imencode(".jpg", img)[1].tobytes()


def test_depth_service_keeps_raw_and_records_calibration(tmp_path: Path) -> None:
    calls: list[str] = []

    def calibrator(pano_id: str, depth: np.ndarray, rig: np.ndarray | None):  # noqa: ANN202
        calls.append(pano_id)
        if pano_id == "skipme":
            return None, {"version": CALIBRATION_VERSION, "skipped": "no reconstruction"}
        return depth * 2, {"version": CALIBRATION_VERSION, "points": 500}

    jobs = JobQueue()
    service = DepthService(tmp_path, jobs, lambda: (FlatModel(), None), "v", calibrator=calibrator)
    for pid in ("abc123", "skipme"):
        job, _ = service.request(pid, _jpeg())
        assert job is not None and jobs.wait(job.id, 30).status == "done"
    d = tmp_path / "panos"
    raw, cal = load_depth_png(d / "abc123" / "depth_raw.png"), load_depth_png(d / "abc123" / "depth.png")
    solid = raw < SKY_M * 0.99
    assert np.allclose(cal[solid], np.minimum(raw[solid] * 2, SKY_M), atol=0.02)
    assert json.loads((d / "abc123" / "depth.json").read_text())["calibration"]["points"] == 500
    skipped = json.loads((d / "skipme" / "depth.json").read_text())["calibration"]
    assert skipped["skipped"] == "no reconstruction"
    assert np.array_equal(load_depth_png(d / "skipme" / "depth.png"), load_depth_png(d / "skipme" / "depth_raw.png"))

    # ensure_calibrated: a calibrated pano is left alone; a skipped one is retried.
    calls.clear()
    service.ensure_calibrated("abc123")
    service.ensure_calibrated("skipme")
    assert calls == ["skipme"]

    # Depth stored before calibration existed: depth.png becomes depth_raw.png first.
    old = tmp_path / "panos" / "old1"
    save_depth_png(old / "depth.png", np.full((8, 16), 5.0, np.float32))
    (old / "depth.json").write_text(json.dumps({"modelVersion": "v"}))
    info = service.ensure_calibrated("old1")
    assert info is not None and info["calibration"]["points"] == 500
    assert np.allclose(load_depth_png(old / "depth_raw.png"), 5.0)
    assert np.allclose(load_depth_png(old / "depth.png"), 10.0)
