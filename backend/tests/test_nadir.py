"""The street under the rider (pipeline/nadir.py, POST /nadir), with synthetic scenes."""

from __future__ import annotations

import json

import cv2
import numpy as np
from fastapi.testclient import TestClient

from backend.api.config import Settings
from backend.api.main import create_app
from backend.pipeline.consistency import Pose
from backend.pipeline.equirect import equirect_directions
from backend.pipeline.nadir import V0, apply_patch, band_rows, clean_nadir, ground_depth
from backend.tests.test_api_looks import FlatModel, _jpeg

W, H = 512, 256
# Level camera facing north: camera x = east, y = down, z = north (world z up).
LEVEL = np.array([[1.0, 0, 0], [0, 0, -1], [0, 1, 0]])


def _scene(pos: tuple[float, float]) -> tuple[np.ndarray, np.ndarray, Pose, np.ndarray]:
    """A checkerboard street seen from `pos`, a red rider straight down, sky above."""
    pose = Pose(np.array([pos[0], pos[1], 0.0]), LEVEL)
    depth = ground_depth(pose, W, H)
    world = equirect_directions(W, H) @ pose.world_to_cam
    pts = pose.position + world * depth[..., None]
    checker = ((np.floor(pts[..., 0] / 0.5) + np.floor(pts[..., 1] / 0.5)) % 2).astype(np.float32)
    photo = np.where(checker[..., None] > 0, np.array([200, 200, 200]), np.array([60, 60, 60])).astype(np.uint8)
    photo[depth > 600] = (120, 160, 220)
    v = (np.arange(H) + 0.5) / H
    rig = np.repeat((v > 0.82)[:, None], W, axis=1)
    photo[rig] = (220, 20, 20)  # the rider
    return photo, depth, pose, rig


def test_the_rider_is_replaced_by_the_street_the_neighbours_saw() -> None:
    photo, depth, pose, rig = _scene((0.0, 0.0))
    ahead, behind = _scene((0.0, 3.0)), _scene((0.0, -3.0))
    patch, stats = clean_nadir(photo, depth, pose, rig, [ahead, behind])
    assert patch.shape[1] == 2048 and patch.shape[2] == 4
    assert stats["neighboursUsed"] == 2 and stats["fromNeighbours"] > 0.9
    assert abs(stats["cameraHeightM"] - 2.2) < 0.1
    out = apply_patch(photo, patch)
    under = out[int(H * 0.86) :]
    red = (under[..., 0] > 180) & (under[..., 1] < 60)
    assert red.mean() < 0.02  # no rider left
    # The checkerboard continues: both of its tones are there.
    lum = under.mean(-1)
    assert (lum < 100).mean() > 0.2 and (lum > 160).mean() > 0.2
    # Above the band nothing changes.
    assert np.array_equal(out[: band_rows(H) - 1], photo[: band_rows(H) - 1])


def test_without_neighbours_the_rider_is_painted_over() -> None:
    photo, depth, pose, rig = _scene((0.0, 0.0))
    patch, stats = clean_nadir(photo, depth, pose, rig, [])
    assert stats["inpainted"] > 0.99
    under = apply_patch(photo, patch)[int(H * 0.86) :]
    assert ((under[..., 0] > 180) & (under[..., 1] < 60)).mean() < 0.05
    assert 0 < V0 < 1


def test_nadir_route(tmp_path) -> None:  # noqa: ANN001
    app = create_app(Settings(data_dir=tmp_path, device_pref="cpu", cors_origins=[]), load_models=lambda: (FlatModel(), None))
    client = TestClient(app)
    place = {"panoId": "n1", "lat": 60.0, "lng": 25.0, "heading": 0.0, "rotation": None}
    form = {"at": json.dumps(place), "neighbours": "[]"}
    assert client.post("/nadir", data=form).status_code == 409  # no depth yet
    assert client.get("/panos/n1/nadir.png?optional=1").status_code == 204
    res = client.post("/depth", data={"panoId": "n1"}, files={"image": ("e.jpg", _jpeg(), "image/jpeg")})
    if res.status_code == 202:
        assert app.state.jobs.wait(res.json()["job"]["id"], 30).status == "done"
    # The backend reads the photo it was given for depth (stored by Export) or Mapillary.
    (tmp_path / "panos" / "n1" / "equirect.jpg").write_bytes(_jpeg())
    res = client.post("/nadir", data=form)
    assert res.status_code == 202
    job = app.state.jobs.wait(res.json()["job"]["id"], 30).to_dict()
    assert job["status"] == "done", job
    png = client.get("/panos/n1/nadir.png")
    assert png.status_code == 200
    img = cv2.imdecode(np.frombuffer(png.content, np.uint8), cv2.IMREAD_UNCHANGED)
    assert img.ndim == 3 and img.shape[2] == 4
    again = client.post("/nadir", data=form)
    assert again.status_code == 200 and again.json()["nadir"]["version"] == job["result"]["version"]
