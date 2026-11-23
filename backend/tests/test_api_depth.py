"""Depth routes and the job queue, with fake models (no weights, no GPU)."""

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
from backend.api.jobs import JobQueue
from backend.api.main import create_app
from backend.pipeline.depth import load_depth_png


class FlatModel:
    max_depth = 80.0

    def __call__(self, images: Sequence[np.ndarray]) -> list[np.ndarray]:
        return [np.full(i.shape[:2], 10.0, np.float32) for i in images]


def _jpeg(w: int = 512, h: int = 256) -> bytes:
    img = np.random.default_rng(0).integers(0, 255, (h, w, 3), dtype=np.uint8)
    return cv2.imencode(".jpg", img)[1].tobytes()


@pytest.fixture()
def env(tmp_path: Path):  # noqa: ANN201
    settings = Settings(data_dir=tmp_path, device_pref="cpu", cors_origins=["http://localhost:5173"])
    loads = []

    def load():  # noqa: ANN202
        loads.append(1)
        return FlatModel(), None

    app = create_app(settings, load_models=load)
    return TestClient(app), app, tmp_path, loads


def _wait(app, job_id: str) -> dict:  # noqa: ANN001
    return app.state.jobs.wait(job_id, 30).to_dict()


def test_depth_job_then_cache(env) -> None:  # noqa: ANN001
    client, app, data, loads = env
    res = client.post("/depth", data={"panoId": "abc123"}, files={"image": ("e.jpg", _jpeg(), "image/jpeg")})
    assert res.status_code == 202
    job = _wait(app, res.json()["job"]["id"])
    assert job["status"] == "done", job
    assert job["result"]["url"] == "/panos/abc123/depth.png"

    png = data / "panos" / "abc123" / "depth.png"
    depth = load_depth_png(png)
    assert depth.shape == (512, 1024)
    meta = json.loads((png.parent / "depth.json").read_text())
    assert meta["units"] == "cm" and meta["imageSha1"]
    assert (data / "eval" / "timings.jsonl").read_text().count('"step": "depth.pano"') == 1

    # Cached: answered immediately, no new job, model loaded once.
    again = client.post("/depth", data={"panoId": "abc123"}, files={"image": ("e.jpg", _jpeg(), "image/jpeg")})
    assert again.status_code == 200 and again.json()["status"] == "done"
    assert client.get("/depth/abc123").json()["panoId"] == "abc123"
    got = client.get("/panos/abc123/depth.png")
    assert got.status_code == 200 and got.headers["content-type"] == "image/png"
    assert client.get(f"/jobs/{job['id']}/result").json()["panoId"] == "abc123"
    assert len(loads) == 1
    assert client.get("/health").json()["models"]["loaded"] is True


def test_uses_exported_equirect(env) -> None:  # noqa: ANN001
    client, app, data, _ = env
    (data / "panos" / "exp1").mkdir(parents=True)
    (data / "panos" / "exp1" / "equirect.jpg").write_bytes(_jpeg())
    res = client.post("/depth", data={"panoId": "exp1"})
    assert res.status_code == 202
    assert _wait(app, res.json()["job"]["id"])["status"] == "done"


def test_errors(env) -> None:  # noqa: ANN001
    client, *_ = env
    assert client.post("/depth", data={"panoId": "../etc"}).status_code == 400
    assert client.post("/depth", data={"panoId": "nope"}).status_code == 404
    square = client.post("/depth", data={"panoId": "sq"}, files={"image": ("e.jpg", _jpeg(256, 256), "image/jpeg")})
    assert square.status_code == 422
    junk = client.post("/depth", data={"panoId": "junk"}, files={"image": ("e.jpg", b"notanimage", "image/jpeg")})
    assert junk.status_code == 422
    assert client.get("/depth/missing").status_code == 404
    assert client.get("/panos/missing/depth.png").status_code == 404
    assert client.get("/panos/missing/depth.png?optional=1").status_code == 204
    assert client.get("/jobs/zzz").status_code == 404


def test_queue_dedups_and_cancels() -> None:
    q = JobQueue()
    gate = threading.Event()

    def slow(ctx):  # noqa: ANN001, ANN202
        gate.wait(5)
        ctx.raise_if_cancelled()
        return {"ok": True}

    first = q.submit("t", "k1", slow)
    assert q.submit("t", "k1", slow) is first  # same key while active
    queued = q.submit("t", "k2", slow)
    assert q.cancel(queued.id).status == "cancelled"  # queued: cancelled at once
    q.cancel(first.id)  # running: cooperative
    gate.set()
    assert q.wait(first.id).status == "cancelled"
    ok = q.submit("t", "k1", lambda ctx: {"v": 1})
    assert q.wait(ok.id).result == {"v": 1}
    failing = q.submit("t", "k3", lambda ctx: 1 / 0)
    done = q.wait(failing.id)
    assert done.status == "error" and "ZeroDivisionError" in (done.error or "")
