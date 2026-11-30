"""Shared looks (Stage 6c B): baking stops from keyframes, and the shared tour job."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient

from backend.api.config import Settings
from backend.api.main import create_app
from backend.pipeline.appearance import Keyframe, bake, keyframe_indices
from backend.pipeline.consistency import stop_pose, warp_to
from backend.pipeline.depth import SKY_M
from backend.tests.test_api_looks import FakeStylizer, FlatModel
from backend.tests.test_api_tours import _store
from backend.tests.test_consistency import box_scene, texture

W, H = 256, 128


def pose_at(east_m: float, heading: float = 0.0):  # noqa: ANN201
    return stop_pose((60.0, 25.0), 60.0, 25.0 + east_m / 55_600, heading, None)


def tinted(pose, tint: tuple[int, int, int]) -> np.ndarray:  # noqa: ANN001
    """A 'look': the world texture seen from `pose`, tinted (so keyframes are told apart)."""
    rgb, _ = texture(pose)
    return np.clip(rgb.astype(int) // 2 + np.array(tint), 0, 255).astype(np.uint8)


def test_keyframe_indices() -> None:
    assert keyframe_indices(1) == [0]
    assert keyframe_indices(9) == [0, 4, 8]
    assert keyframe_indices(10) == [0, 4, 8, 9]
    assert keyframe_indices(0) == []


def test_well_seen_surfaces_get_one_look_whatever_the_stop() -> None:
    a, b = pose_at(0.0), pose_at(8.0, 40.0)
    kfs = [Keyframe(tinted(a, (100, 0, 0)), box_scene(a), a), Keyframe(tinted(b, (0, 0, 100)), box_scene(b), b)]
    s1, s2 = pose_at(3.0, 300.0), pose_at(5.0, 120.0)
    own1, own2 = np.full((H, W, 3), 30, np.uint8), np.full((H, W, 3), 220, np.uint8)  # very different own looks
    b1 = bake(texture(s1)[0], box_scene(s1), s1, kfs, W, H, own=own1)
    b2 = bake(texture(s2)[0], box_scene(s2), s2, kfs, W, H, own=own2)
    # Facades and sky come from the keyframes; both keyframes own something; sky from the first.
    assert (b1.shared > 0.99).mean() > 0.5 and set(np.unique(b1.owner)) >= {0, 1}
    sky1 = box_scene(s1) >= SKY_M * 0.99
    assert (b1.owner[sky1 & (b1.shared > 0.5)] == 0).mean() > 0.9  # near rooftops kf 0 may see a wall
    # Where both stops trust the keyframes, carrying stop 1's bake into stop 2 gives stop 2's
    # pixels, although their own looks differ completely.
    carried, ok = warp_to(b1.rgb, box_scene(s1), s1, box_scene(s2), s2, W, H)
    back, _ = warp_to(b1.shared[..., None].repeat(3, 2).astype(np.float32), box_scene(s1), s1, box_scene(s2), s2, W, H)
    ok &= (back[..., 0] > 0.99) & (b2.shared > 0.99)
    assert ok.sum() > 1000
    assert np.median(np.abs(carried.astype(int) - b2.rgb.astype(int)).mean(-1)[ok]) < 6


def test_near_ground_and_rig_use_the_stops_own_look() -> None:
    a = pose_at(0.0)
    kf_rgb = tinted(a, (0, 80, 0))
    rig = np.zeros((H, W), bool)
    rig[-20:] = True
    kf_rgb[rig] = (255, 0, 0)  # the keyframe's rider: must never be carried elsewhere
    kf = Keyframe(kf_rgb, box_scene(a), a, rig)
    s = pose_at(6.0)
    depth = box_scene(s).copy()
    depth[-12:] = 0.4  # this stop's own rider right under the camera
    own = np.full((H, W, 3), 200, np.uint8)
    baked = bake(texture(s)[0], depth, s, [kf], W, H, own=own)
    red = (baked.rgb[..., 0] > 200) & (baked.rgb[..., 1] < 60) & (baked.rgb[..., 2] < 60)
    assert not red.any()
    assert np.all(baked.owner[-6:] == -1) and np.allclose(baked.rgb[-6:], 200, atol=2)
    # Ground right below the stop is seen from ~6 m by the keyframe: too coarse, so own look.
    lat = (0.5 - (np.arange(H) + 0.5) / H) * 180
    near_ground = (lat < -50)[:, None] & (lat > -70)[:, None] & np.ones((1, W), bool)
    assert baked.shared[near_ground].mean() < 0.2
    # Without an own look, the photo fills in (colour-matched), not a flat colour.
    photo_fill = bake(texture(s)[0], depth, s, [kf], W, H)
    assert photo_fill.rgb[-6:].std() > 1


@pytest.fixture()
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):  # noqa: ANN201
    monkeypatch.setenv("VITE_MAPILLARY_TOKEN", "")

    class Editor:
        model_id = "fake-hosted"
        last_neurons = 1.0

        def __init__(self) -> None:
            self.calls: list[tuple[str, int]] = []

        def edit(self, prompt, images, width, height, seed, guidance=None):  # noqa: ANN001, ANN201
            self.calls.append((prompt, len(images)))
            return np.full((height, width, 3), 60 + 10 * len(self.calls), np.uint8)

    editor = Editor()
    settings = Settings(data_dir=tmp_path, device_pref="cpu", cors_origins=["http://localhost:5173"])
    app = create_app(
        settings,
        load_models=lambda: (FlatModel(), None),
        load_stylizer=lambda: FakeStylizer(),
        load_editor=lambda: editor,
    )
    for i in range(6):
        _store(tmp_path, f"p{i}", i)
    return TestClient(app), app, tmp_path, editor


def test_shared_tour_makes_keyframes_then_every_stop(env) -> None:  # noqa: ANN001
    client, app, data, editor = env
    stops = [
        {"panoId": f"p{i}", "lat": 60.0, "lng": 25.0 + i * 4 / 55_600, "heading": 90.0, "attribution": "© t / Mapillary"}
        for i in range(6)
    ]
    body = {
        "route": {"id": "r1", "name": "Test", "stops": stops},
        "vibe": {"preset": "snow", "engine": "hosted"},
        "consistency": "shared",
    }
    job = app.state.jobs.wait(client.post("/tours", json=body).json()["job"]["id"], 120)
    assert job.status == "done", job.error
    # Keyframes p0, p4, p5 first, then own looks for p1–p3; two calls each (seam pass).
    # Everything after the first keyframe is shown the shared street as a reference.
    assert len(editor.calls) == 12
    assert [n for _, n in editor.calls] == [1, 1] + [2] * 10
    assert "second image" in editor.calls[2][0] and "second image" not in editor.calls[0][0]
    summary = job.result
    assert summary["keyframes"] == 3 and list(summary["stops"]) == [f"p{i}" for i in range(6)]
    route = json.loads((data / "routes" / "r1.json").read_text())
    look = route["looks"][0]
    assert look["consistency"] == "shared" and look["keyframes"] == ["p0", "p4", "p5"]
    info = json.loads((data / "panos" / "p2" / "looks" / f"{summary['stops']['p2']['key']}.json").read_text())
    assert info["attribution"] == "© t / Mapillary" and info["appearance"]["keyframes"] == ["p0", "p4", "p5"]

    # Rerun: everything cached, no new calls.
    again = app.state.jobs.wait(client.post("/tours", json=body).json()["job"]["id"], 120)
    assert again.status == "done" and len(editor.calls) == 12
