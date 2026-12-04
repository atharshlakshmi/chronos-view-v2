"""Look routes and service with fake models (no weights, no GPU)."""

from __future__ import annotations

import json
import threading
from collections.abc import Sequence
from pathlib import Path

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

from backend.api.config import Settings
from backend.pipeline import hosted
from backend.api.main import create_app


class FlatModel:
    max_depth = 80.0

    def __call__(self, images: Sequence[np.ndarray]) -> list[np.ndarray]:
        return [np.full(i.shape[:2], 10.0, np.float32) for i in images]


class FakeStylizer:
    """Inverts the init image; records calls; optionally blocks until released."""

    model_id = "fake"

    def __init__(self) -> None:
        self.calls: list[dict] = []
        self.gate: threading.Event | None = None

    def __call__(self, init_rgb, control_rgb, *, progress, cancelled, **kw):  # noqa: ANN001, ANN003, ANN204
        self.calls.append({"shape": init_rgb.shape, "control": control_rgb.shape, **kw})
        for i in range(4):
            if self.gate is not None:
                self.gate.wait(5)
            if cancelled():
                from backend.pipeline.stylize import Cancelled

                raise Cancelled()
            progress((i + 1) / 5, f"step {i + 1}/4")
        return 255 - init_rgb


class FakeEditor:
    """Hosted model stand-in: a flat grey image of the asked size."""

    model_id = "fake-hosted"
    last_neurons = 1.0

    def __init__(self) -> None:
        self.calls: list[str] = []

    def edit(self, prompt, images, width, height, seed, guidance=None):  # noqa: ANN001, ANN201
        self.calls.append(prompt)
        return np.full((height, width, 3), 128, np.uint8)


def _jpeg(w: int = 512, h: int = 256) -> bytes:
    img = np.random.default_rng(0).integers(0, 255, (h, w, 3), dtype=np.uint8)
    return cv2.imencode(".jpg", img)[1].tobytes()


@pytest.fixture()
def env(tmp_path: Path):  # noqa: ANN201
    settings = Settings(data_dir=tmp_path, device_pref="cpu", cors_origins=["http://localhost:5173"])
    fake = FakeStylizer()
    loads: list[int] = []

    def load_stylizer():  # noqa: ANN202
        loads.append(1)
        return fake

    app = create_app(
        settings,
        load_models=lambda: (FlatModel(), None),
        load_stylizer=load_stylizer,
        load_editor=FakeEditor,
    )
    return TestClient(app), app, tmp_path, fake, loads


def _post(client, params: dict, image: bool = True, pano: str = "abc123"):  # noqa: ANN001, ANN202
    files = {"image": ("e.jpg", _jpeg(), "image/jpeg")} if image else None
    return client.post("/looks", data={"panoId": pano, "params": json.dumps(params)}, files=files)


def test_look_job_computes_depth_then_caches(env) -> None:  # noqa: ANN001
    client, app, data, fake, loads = env
    params = {"preset": "snow", "size": "preview"}
    res = _post(client, params)
    assert res.status_code == 202
    job = app.state.jobs.wait(res.json()["job"]["id"], 30).to_dict()
    assert job["status"] == "done", job
    look = job["result"]
    assert look["url"].startswith("/panos/abc123/looks/") and look["params"]["preset"] == "snow"
    assert (data / "panos/abc123/depth.png").exists()  # depth was made first, in the same job
    assert fake.calls[0]["shape"] == (512, 1024, 3) and "snow" in fake.calls[0]["prompt"]

    img = client.get(look["url"])
    assert img.status_code == 200 and img.headers["content-type"] == "image/jpeg"
    listed = client.get("/looks/abc123").json()["looks"]
    assert [i["key"] for i in listed] == [look["key"]]
    index = json.loads((data / "panos/abc123/looks/index.json").read_text())
    assert index["looks"][0]["key"] == look["key"]

    # Same params again: instant, no upload needed, model called once.
    again = _post(client, params, image=False)
    assert again.status_code == 200 and again.json()["look"]["key"] == look["key"]
    assert len(fake.calls) == 1 and loads == [1]


def test_sun_changes_the_init_image(env) -> None:  # noqa: ANN001
    client, app, *_ = env
    keys = set()
    for az in (90, -90):
        res = _post(client, {"preset": "cyberpunk", "size": "preview", "sun": {"azimuth": az, "elevation": 30}})
        keys.add(app.state.jobs.wait(res.json()["job"]["id"], 30).result["key"])
    assert len(keys) == 2


def test_bad_requests(env) -> None:  # noqa: ANN001
    client, *_ = env
    assert _post(client, {"preset": "nope"}).status_code == 422
    assert _post(client, {"preset": "snow"}, image=False).status_code == 404  # nothing stored
    assert _post(client, {"preset": "snow"}, pano="../x").status_code == 400
    assert client.get("/panos/abc123/looks/..%2Fmeta.jpg").status_code in (400, 404)
    presets = client.get("/looks/presets").json()
    assert len(presets) == 10 and {"snow", "rainy-night", "cyberpunk", "pixel-art"} <= {p["id"] for p in presets}
    assert client.get("/health").json()["features"]["looks"] is True


def test_cancel_a_running_look(env) -> None:  # noqa: ANN001
    client, app, data, fake, _ = env
    fake.gate = threading.Event()
    res = _post(client, {"prompt": "a street on Mars", "size": "preview"})
    job_id = res.json()["job"]["id"]
    client.post(f"/jobs/{job_id}/cancel")
    fake.gate.set()
    assert app.state.jobs.wait(job_id, 30).status == "cancelled"
    assert client.get("/looks/abc123").json()["looks"] == []


def test_hosted_look_needs_no_depth_and_has_its_own_cache(env) -> None:  # noqa: ANN001
    client, app, data, fake, loads = env
    res = _post(client, {"preset": "snow", "engine": "hosted"})
    assert res.status_code == 202
    job = app.state.jobs.wait(res.json()["job"]["id"], 30).to_dict()
    assert job["status"] == "done", job
    look = job["result"]
    assert look["params"]["engine"] == "hosted" and look["model"] == "fake-hosted"
    assert look["stats"]["width"] == 1024 and look["stats"]["seamPass"] is True
    assert look["modelVersion"].startswith(f"{hosted.HOSTED_VERSION}|")
    assert not (data / "panos/abc123/depth.png").exists() and fake.calls == [] and loads == []
    # A typed look goes to the hosted model too, wrapped in the keep-the-street instruction.
    typed = _post(client, {"prompt": "a foggy autumn morning", "engine": "hosted"})
    assert typed.status_code == 202
    tjob = app.state.jobs.wait(typed.json()["job"]["id"], 30).to_dict()
    assert tjob["status"] == "done", tjob
    assert "a foggy autumn morning" in tjob["result"]["stats"]["prompt"]
    assert tjob["result"]["label"] == "a foggy autumn morning"
    # The local look with the same preset is a different look.
    local = _post(client, {"preset": "snow"})
    assert local.status_code == 202
    listed = client.get("/looks/abc123").json()["looks"]
    assert look["key"] in {i["key"] for i in listed}


def test_hosted_look_without_keys_or_quota(tmp_path: Path) -> None:
    from backend.pipeline.hosted import MissingCredentials, QuotaLedger

    settings = Settings(data_dir=tmp_path, device_pref="cpu", cors_origins=[])

    def no_keys():  # noqa: ANN202
        raise MissingCredentials("Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN")

    app = create_app(settings, load_models=lambda: (FlatModel(), None), load_editor=no_keys)
    client = TestClient(app)
    assert _post(client, {"preset": "snow", "engine": "hosted"}).status_code == 503
    assert client.get("/health").json()["features"]["hostedLooks"] is False

    app = create_app(settings, load_models=lambda: (FlatModel(), None), load_editor=FakeEditor)
    QuotaLedger(tmp_path / "eval" / "quota.json").add(9999)
    assert _post(TestClient(app), {"preset": "snow", "engine": "hosted"}).status_code == 429


def test_hosted_look_does_not_wait_behind_gpu_jobs(env) -> None:  # noqa: ANN001
    client, app, *_ = env
    gate = threading.Event()

    def slow_gpu_job(ctx):  # noqa: ANN001, ANN202
        gate.wait(10)
        return {}

    blocker = app.state.jobs.submit("depth", "depth:slow", slow_gpu_job)
    res = _post(client, {"preset": "cyberpunk", "engine": "hosted"})
    job = app.state.jobs.wait(res.json()["job"]["id"], 5)
    assert job.status == "done" and job.lane == "light"
    assert app.state.jobs.get(blocker.id).status == "running"
    gate.set()
    assert app.state.jobs.wait(blocker.id, 5).status == "done"
