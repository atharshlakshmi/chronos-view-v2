"""Looks that take after styled neighbours (api/neighbours.py), with fake models."""

from __future__ import annotations

import json

import numpy as np
import pytest
from fastapi.testclient import TestClient

from backend.api.config import Settings
from backend.api.main import create_app
from backend.api.neighbours import NotEnough, Placed, base_of
from backend.pipeline.appearance import Keyframe, bake
from backend.pipeline.consistency import Pose
from backend.tests.test_api_looks import FakeEditor, FlatModel, _jpeg

HOSTED = {"preset": "cyberpunk", "engine": "hosted"}


def _place(pano: str, key: str | None = None, east_m: float = 0.0) -> dict:
    # ~1e-5° of longitude is ~0.56 m at 60°N; close enough for "nearby".
    d = {"panoId": pano, "lat": 60.0, "lng": 25.0 + east_m / 55600.0, "heading": 0.0, "rotation": None}
    return {**d, "key": key} if key else d


@pytest.fixture()
def env(tmp_path):  # noqa: ANN001, ANN201
    settings = Settings(data_dir=tmp_path, device_pref="cpu", cors_origins=[])
    app = create_app(settings, load_models=lambda: (FlatModel(), None), load_editor=FakeEditor)
    return TestClient(app), app


def _done(app, res) -> dict:  # noqa: ANN001
    body = res.json()
    if body.get("status") == "done":
        return body["look"]
    job = app.state.jobs.wait(body["job"]["id"], 30).to_dict()
    assert job["status"] == "done", job
    return job["result"]


def _styled(client, app, pano: str) -> dict:  # noqa: ANN001
    """A pano with depth and a hosted look."""
    files = {"image": ("e.jpg", _jpeg(), "image/jpeg")}
    res = client.post("/depth", data={"panoId": pano}, files=files)
    if res.status_code == 202:
        assert app.state.jobs.wait(res.json()["job"]["id"], 30).status == "done"
    files = {"image": ("e.jpg", _jpeg(), "image/jpeg")}
    return _done(app, client.post("/looks", data={"panoId": pano, "params": json.dumps(HOSTED)}, files=files))


def test_borrowed_look_from_a_neighbour(env) -> None:  # noqa: ANN001
    client, app = env
    src = _styled(client, app, "src1")
    form = {
        "at": json.dumps(_place("dst1")),
        "params": json.dumps(HOSTED),
        "sources": json.dumps([_place("src1", src["key"])]),
    }
    files = {"image": ("e.jpg", _jpeg(), "image/jpeg")}
    look = _done(app, client.post("/looks/borrow", data=form, files=files))
    assert look["params"]["consistency"] == "borrowed" and look["params"]["preset"] == "cyberpunk"
    assert look["borrowed"]["sources"] == [{"panoId": "src1", "key": src["key"]}]
    assert look["stats"]["shared"] > 0.9  # same spot: the neighbour saw everything
    assert look["key"] in {i["key"] for i in client.get("/looks/dst1").json()["looks"]}
    # Asked again: answered from the store, no job.
    again = client.post("/looks/borrow", data=form, files={"image": ("e.jpg", _jpeg(), "image/jpeg")})
    assert again.status_code == 200 and again.json()["look"]["key"] == look["key"]
    # A source that doesn't exist (or another look kind) can't lend anything.
    bad = {**form, "sources": json.dumps([_place("src1", "f" * 40)])}
    assert client.post("/looks/borrow", data=bad).status_code == 409
    other = {**form, "params": json.dumps({"preset": "snow", "engine": "hosted"})}
    assert client.post("/looks/borrow", data=other).status_code == 409


def test_look_made_with_a_neighbour_as_reference(env) -> None:  # noqa: ANN001
    client, app = env
    src = _styled(client, app, "src2")
    form = {
        "panoId": "dst2",
        "params": json.dumps(HOSTED),
        "at": json.dumps(_place("dst2", east_m=3.0)),
        "reference": json.dumps(_place("src2", src["key"])),
    }
    # Without the photo the backend asks for it (the frontend then uploads).
    assert client.post("/looks", data=form).status_code == 404
    look = _done(app, client.post("/looks", data=form, files={"image": ("e.jpg", _jpeg(), "image/jpeg")}))
    assert look["params"]["consistency"] == "neighbour" and look["params"]["anchor"] == src["key"]
    assert "already restyled" in look["stats"]["prompt"] and look["stats"]["references"] == 1
    assert look["neighbour"]["panoId"] == "src2"
    # A reference too far away: a plain look instead.
    far = {**form, "panoId": "dst3", "at": json.dumps(_place("dst3", east_m=500.0))}
    plain = _done(app, client.post("/looks", data=far, files={"image": ("e.jpg", _jpeg(), "image/jpeg")}))
    assert plain["params"]["consistency"] is None


def test_placement_and_base_params() -> None:
    p = Placed.from_dict({"panoId": "a1", "lat": 1, "lng": 2, "heading": 3, "rotation": [0.1, 0.2, 0.3]})
    assert p.rotation == [0.1, 0.2, 0.3] and p.key is None
    with pytest.raises(ValueError):
        Placed.from_dict({"panoId": "a1", "lat": 1, "lng": 2}, need_key=True)
    with pytest.raises(ValueError):
        Placed.from_dict({"panoId": "../x", "lat": 1, "lng": 2})
    assert base_of({"preset": "snow", "consistency": "borrowed", "anchor": "k"}) == {"preset": "snow"}
    assert issubclass(NotEnough, ValueError)


def test_relaxed_trust_covers_the_near_ground() -> None:
    """With the tour's limits the near ground seen from 6 m away is not trusted; a borrowed
    look's looser limits take the neighbour's look there instead of the photo."""
    h, w = 64, 128
    v = (np.arange(h) + 0.5) / h
    # Flat ground 2.2 m below the camera, sky above the horizon.
    lat = (0.5 - v) * np.pi
    ground = np.where(lat < -0.02, 2.2 / np.maximum(np.sin(-lat), 1e-3), 650.0)
    depth = np.repeat(np.minimum(ground, 650.0)[:, None], w, axis=1).astype(np.float32)
    eye = np.array([[1.0, 0, 0], [0, 0, -1], [0, 1, 0]])
    kf = Keyframe(np.full((h, w, 3), 200, np.uint8), depth, Pose(np.array([6.0, 0, 0]), eye))
    photo = np.full((h, w, 3), 50, np.uint8)
    pose = Pose(np.zeros(3), eye)
    tight = bake(photo, depth, pose, [kf], w, h).shared
    loose = bake(photo, depth, pose, [kf], w, h, mag=(4.0, 8.0)).shared
    near = slice(int(h * 0.8), int(h * 0.95))  # 37–80° below the horizon
    assert tight[near].mean() < 0.3 and loose[near].mean() > 0.95
