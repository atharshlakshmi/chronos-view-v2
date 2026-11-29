"""Camera rig mask (pipeline/rig.py) and how the depth job stores it."""

from __future__ import annotations

import json
from collections.abc import Sequence
from pathlib import Path

import cv2
import numpy as np
from fastapi.testclient import TestClient

from backend.api.config import Settings
from backend.api.main import create_app
from backend.pipeline.rig import DOWN_VIEW, RIG_HEIGHT, RIG_WIDTH, rig_mask_from_probability


def _blob(prob: np.ndarray, cx: int, cy: int, r: int) -> None:
    cv2.circle(prob, (cx, cy), r, 1.0, -1)


def _row(deg_below: float) -> int:
    return int((0.5 + deg_below / 180) * RIG_HEIGHT)


def test_keeps_the_rider_below_the_camera_and_not_pedestrians() -> None:
    s = DOWN_VIEW.size
    prob = np.zeros((s, s), np.float32)
    _blob(prob, s // 2, s // 2, 40)  # the rider, straight down
    _blob(prob, s // 2 + 200, s // 2, 15)  # a pedestrian off to the side
    mask = rig_mask_from_probability(prob)
    assert mask.shape == (RIG_HEIGHT, RIG_WIDTH)
    assert mask[-1].mean() > 0.9  # straight down is rig
    assert mask[: _row(15)].max() == 0  # nothing near the horizon or above
    assert (mask > 0.5).mean() < 0.25  # pixel count: the bottom rows are all "straight down"
    # The pedestrian was not kept: only one component (around the nadir) is masked.
    n, _ = cv2.connectedComponents((mask > 0.5).astype(np.uint8))
    assert n == 2


def test_nothing_found_gives_an_empty_mask() -> None:
    s = DOWN_VIEW.size
    assert rig_mask_from_probability(np.zeros((s, s), np.float32)).max() == 0


class FlatModel:
    max_depth = 80.0

    def __call__(self, images: Sequence[np.ndarray]) -> list[np.ndarray]:
        return [np.full(i.shape[:2], 10.0, np.float32) for i in images]


class FakeSegmenter:
    """No sky; a rider-sized blob straight down."""

    def __call__(self, images: Sequence[np.ndarray]) -> list[np.ndarray]:
        return [np.zeros(i.shape[:2], bool) for i in images]

    def rig_probability(self, images: Sequence[np.ndarray]) -> list[np.ndarray]:
        out = []
        for i in images:
            p = np.zeros(i.shape[:2], np.float32)
            _blob(p, i.shape[1] // 2, i.shape[0] // 2, i.shape[0] // 12)
            out.append(p)
        return out


def test_depth_job_writes_the_rig_mask(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path, device_pref="cpu", cors_origins=["http://localhost:5173"])
    app = create_app(settings, load_models=lambda: (FlatModel(), FakeSegmenter()))
    client = TestClient(app)
    img = np.random.default_rng(0).integers(0, 255, (256, 512, 3), dtype=np.uint8)
    jpeg = cv2.imencode(".jpg", img)[1].tobytes()
    assert client.get("/panos/r1/rig.png?optional=1").status_code == 204
    res = client.post("/depth", data={"panoId": "r1"}, files={"image": ("e.jpg", jpeg, "image/jpeg")})
    job = app.state.jobs.wait(res.json()["job"]["id"], 30).to_dict()
    assert job["status"] == "done", job
    assert job["result"]["rig"]["url"] == "/panos/r1/rig.png"
    meta = json.loads((tmp_path / "panos" / "r1" / "depth.json").read_text())
    assert meta["rig"]["version"] == "rig-v1" and 0 < meta["rig"]["fraction"] < 0.2
    got = client.get("/panos/r1/rig.png")
    assert got.status_code == 200 and got.headers["content-type"] == "image/png"
    mask = cv2.imdecode(np.frombuffer(got.content, np.uint8), cv2.IMREAD_UNCHANGED)
    assert mask.shape == (RIG_HEIGHT, RIG_WIDTH) and mask.dtype == np.uint8
    assert mask[-1].min() == 255


def test_ensure_rig_adds_the_mask_to_older_depth(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path, device_pref="cpu", cors_origins=["http://localhost:5173"])
    app = create_app(settings, load_models=lambda: (FlatModel(), FakeSegmenter()))
    service = app.state.depth
    img = np.random.default_rng(1).integers(0, 255, (256, 512, 3), dtype=np.uint8)
    jpeg = cv2.imencode(".jpg", img)[1].tobytes()
    job, _ = service.request("r2", jpeg)
    app.state.jobs.wait(job.id, 30)
    meta_path = tmp_path / "panos" / "r2" / "depth.json"
    meta = json.loads(meta_path.read_text())
    meta.pop("rig")  # as written before the rig mask existed
    meta_path.write_text(json.dumps(meta))
    (tmp_path / "panos" / "r2" / "rig.png").unlink()
    info = service.ensure_rig("r2", jpeg)
    assert info is not None and info["rig"]["version"] == "rig-v1"
    assert (tmp_path / "panos" / "r2" / "rig.png").exists()
    assert service.ensure_rig("missing", jpeg) is None
