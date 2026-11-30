"""Tour routes and job with fake models (no weights, no GPU, no network)."""

from __future__ import annotations

import json
from pathlib import Path

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

from backend.api.config import Settings
from backend.api.main import create_app
from backend.pipeline.stylize import KNOWN_STRENGTH
from backend.tests.test_api_looks import FakeStylizer, FlatModel


def _store(data: Path, pano_id: str, seed: int) -> None:
    img = np.random.default_rng(seed).integers(0, 255, (256, 512, 3), dtype=np.uint8)
    d = data / "panos" / pano_id
    d.mkdir(parents=True, exist_ok=True)
    (d / "equirect.jpg").write_bytes(cv2.imencode(".jpg", img)[1].tobytes())


STOPS = [
    {"panoId": f"p{i}", "lat": 60.0, "lng": 25.0 + i * 5 / 55_600, "heading": 90.0, "attribution": "© t / Mapillary"}
    for i in range(3)
]


@pytest.fixture()
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):  # noqa: ANN201
    monkeypatch.setenv("VITE_MAPILLARY_TOKEN", "")  # never touch the network
    settings = Settings(data_dir=tmp_path, device_pref="cpu", cors_origins=["http://localhost:5173"])
    fake = FakeStylizer()
    app = create_app(settings, load_models=lambda: (FlatModel(), None), load_stylizer=lambda: fake)
    for i in range(3):
        _store(tmp_path, f"p{i}", i)
    return TestClient(app), app, tmp_path, fake


def _tour(client, consistency: str | None = "warp+colour", stops=STOPS):  # noqa: ANN001, ANN202
    body = {
        "route": {"id": "r1", "name": "Test", "stops": stops},
        "vibe": {"preset": "snow", "size": "preview", "sun": {"bearing": 200, "altitude": 30}},
        "consistency": consistency,
    }
    return client.post("/tours", json=body)


def test_tour_generates_in_order_with_a_manifest(env) -> None:  # noqa: ANN001
    client, app, data, fake = env
    res = _tour(client)
    assert res.status_code == 202
    job = app.state.jobs.wait(res.json()["job"]["id"], 60)
    assert job.status == "done", job.error
    summary = job.result
    assert list(summary["stops"]) == ["p0", "p1", "p2"]
    assert "warpError" in summary["stops"]["p1"] and "warpError" not in summary["stops"]["p0"]
    # Warp-and-refine: later stops start from the warped previous look. Snow is a weather
    # look, so the refine is part of its per-region strength map (covered areas capped).
    assert "refine_mask" not in fake.calls[0] and "refine_mask" not in fake.calls[1]
    assert "strength_map" in fake.calls[0] and "edges_rgb" in fake.calls[0]
    assert float(fake.calls[1]["strength_map"].min()) <= KNOWN_STRENGTH + 1e-6
    look1 = json.loads((data / f"panos/p1/looks/{summary['stops']['p1']['key']}.json").read_text())
    assert look1["params"]["anchor"] == summary["stops"]["p0"]["key"]
    assert look1["attribution"].startswith("©")

    route = client.get("/routes/r1").json()
    assert route["looks"][0]["stops"]["p2"]["key"] == summary["stops"]["p2"]["key"]
    assert route["looks"][0]["consistency"] == "warp+colour"
    assert client.get("/routes").json()[0] == {
        "id": "r1",
        "name": "Test",
        "stops": 3,
        "looks": [{"id": route["looks"][0]["id"], "label": "Snow"}],
    }
    assert (data / "eval" / "tours.jsonl").exists()

    # Resumable: running it again reuses every stop.
    again = app.state.jobs.wait(_tour(client).json()["job"]["id"], 60)
    assert again.result["stops"] == summary["stops"] and len(fake.calls) == 3


def test_missing_image_is_skipped_and_the_chain_restarts(env) -> None:  # noqa: ANN001
    client, app, _, fake = env
    stops = [*STOPS[:1], {**STOPS[1], "panoId": "nope"}, STOPS[2]]
    job = app.state.jobs.wait(_tour(client, "warp", stops).json()["job"]["id"], 60)
    assert job.status == "done"
    assert "nope" in job.result["failed"] and list(job.result["stops"]) == ["p0", "p2"]
    assert "refine_mask" not in fake.calls[1]  # no neighbour to warp from


def test_bad_tours(env) -> None:  # noqa: ANN001
    client, *_ = env
    assert _tour(client, "magic").status_code == 422
    assert _tour(client, None, []).status_code == 422
    assert _tour(client, None, [{"panoId": "../x", "lat": 0, "lng": 0}]).status_code == 422
    assert client.get("/routes/nope").status_code == 404
    saved = client.put("/routes/r2", json={"name": "Two", "stops": STOPS[:2]}).json()
    assert saved["id"] == "r2" and len(saved["stops"]) == 2


def test_resaving_a_route_keeps_looks_for_remaining_stops(env) -> None:  # noqa: ANN001
    client, app, *_ = env
    app.state.jobs.wait(_tour(client).json()["job"]["id"], 60)
    shorter = client.put("/routes/r1", json={"name": "Test", "stops": STOPS[:2]}).json()
    assert set(shorter["looks"][0]["stops"]) == {"p0", "p1"}


def test_route_save_keeps_the_sequence(env) -> None:  # noqa: ANN001
    client, _, data, _ = env
    stops = [{**s, "sequence": "seqA"} for s in STOPS]
    assert client.put("/routes/r9", json={"id": "r9", "name": "T", "stops": stops}).status_code in (200, 201)
    saved = json.loads((data / "routes" / "r9.json").read_text())
    assert [s["sequence"] for s in saved["stops"]] == ["seqA"] * 3
    assert list(saved["stops"][0]).index("sequence") == list(saved["stops"][0]).index("attribution") - 1  # file order kept
