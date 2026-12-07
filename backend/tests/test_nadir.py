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
from backend.pipeline.nadir import (
    V0,
    Neighbour,
    _grow,
    apply_patch,
    band_rows,
    check_patch,
    clean_nadir,
    ground_depth,
    refine_pose,
)
from backend.pipeline.nadir import save as nadir_save
from backend.tests.test_api_looks import FlatModel, _jpeg

W, H = 512, 256
# Level camera facing north: camera x = east, y = down, z = north (world z up).
LEVEL = np.array([[1.0, 0, 0], [0, 0, -1], [0, 1, 0]])


def _scene(
    pos: tuple[float, float], rider_v: float = 0.82, mask_v: float | None = None
) -> tuple[np.ndarray, np.ndarray, Pose, np.ndarray]:
    """A street of random grey tiles seen from `pos`, a red rider straight down (rows below
    `rider_v`; the rig detector found the rows below `mask_v`), sky above."""
    pose = Pose(np.array([pos[0], pos[1], 0.0]), LEVEL)
    depth = ground_depth(pose, W, H)
    world = equirect_directions(W, H) @ pose.world_to_cam
    pts = pose.position + world * depth[..., None]
    ix, iy = np.floor(pts[..., 0] / 0.25), np.floor(pts[..., 1] / 0.25)
    tile = (np.sin(ix * 12.9898 + iy * 78.233) * 43758.5453) % 1.0
    photo = np.repeat((50 + 160 * tile)[..., None], 3, axis=2).astype(np.uint8)
    photo[depth > 600] = (120, 160, 220)
    v = (np.arange(H) + 0.5) / H
    photo[v > rider_v] = (220, 20, 20)  # the rider
    rig = np.repeat((v > (rider_v if mask_v is None else mask_v))[:, None], W, axis=1)
    return photo, depth, pose, rig


def _red(img: np.ndarray) -> float:
    under = img[int(H * 0.8) :]
    return float(((under[..., 0] > 180) & (under[..., 1] < 60)).mean())


def test_the_rider_is_replaced_by_the_street_the_neighbours_saw() -> None:
    photo, depth, pose, rig = _scene((0.0, 0.0))
    ahead, behind = _scene((0.0, 3.0)), _scene((0.0, -3.0))
    patch, stats = clean_nadir(photo, depth, pose, rig, [ahead, behind])
    assert patch.shape[1] == 2048 and patch.shape[2] == 4
    assert stats["neighboursUsed"] == 2 and stats["fromNeighbours"] > 0.9
    assert abs(stats["cameraHeightM"] - 2.2) < 0.1
    assert "rejected" not in stats, stats
    out = apply_patch(photo, patch)
    assert _red(out) < 0.02  # no rider left
    # The street continues: dark and light tiles are both there.
    lum = out[int(H * 0.86) :].mean(-1)
    assert (lum < 100).mean() > 0.1 and (lum > 160).mean() > 0.1
    # Above the band nothing changes.
    assert np.array_equal(out[: band_rows(H) - 1], photo[: band_rows(H) - 1])


def test_without_neighbours_the_rider_is_filled_in_from_the_street_around_it() -> None:
    photo, depth, pose, rig = _scene((0.0, 0.0))
    patch, stats = clean_nadir(photo, depth, pose, rig, [])
    # The neighbours' street can't be used: filled from around it instead (soft, but no rider).
    assert stats["fallback"] == "the neighbours saw too little of the ground"
    assert "rejected" not in stats and stats["inpainted"] == 1.0
    assert _red(apply_patch(photo, patch)) < 0.02
    assert 0 < V0 < 1


def test_the_fill_uses_the_inpainter_when_given_one() -> None:
    photo, depth, pose, rig = _scene((0.0, 0.0))
    calls = []

    def green(rgb: np.ndarray, hole: np.ndarray) -> np.ndarray:  # stands in for LaMa
        calls.append(hole.shape)
        return np.where(hole[..., None], np.array([0, 200, 0], np.uint8), rgb)

    patch, stats = clean_nadir(photo, depth, pose, rig, [], green)
    assert calls and stats["fill"] == "lama"
    under = apply_patch(photo, patch)[int(H * 0.9) :]
    assert ((under[..., 1] > 150) & (under[..., 0] < 60)).mean() > 0.9
    assert clean_nadir(photo, depth, pose, rig, [])[1]["fill"] == "telea"


def test_a_rider_nothing_found_is_filled_around_straight_down() -> None:
    photo, depth, pose, rig = _scene((0.0, 0.0), rider_v=0.9)
    patch, stats = clean_nadir(photo, depth, pose, np.zeros_like(rig), [])
    assert stats["fallback"] == "no rider found under the camera"
    assert _red(apply_patch(photo, patch)) < 0.02


def test_a_misplaced_neighbour_is_moved_to_where_its_ground_matches() -> None:
    photo, depth, pose, rig = _scene((0.0, 0.0))
    n_photo, n_depth, true_pose, n_rig = _scene((0.0, 3.0))
    off = Pose(true_pose.position + np.array([0.75, -0.5, 0.0]), true_pose.world_to_cam)
    moved, before, after = refine_pose(photo.astype(np.float32), pose, rig, Neighbour(n_photo, n_depth, off, n_rig), 2.2)
    assert after > before + 0.2
    assert np.linalg.norm(moved.position - true_pose.position) < 0.2
    # Well placed already: left where it is.
    same, b2, a2 = refine_pose(photo.astype(np.float32), pose, rig, Neighbour(n_photo, n_depth, true_pose, n_rig), 2.2)
    assert np.allclose(same.position, true_pose.position) and a2 == b2


def test_a_rider_the_detector_missed_is_found_where_the_neighbours_saw_street() -> None:
    # The red rider reaches up to v = 0.82 (32° from straight down); the detector only found
    # it below v = 0.9.
    photo, depth, pose, rig = _scene((0.0, 0.0), rider_v=0.82, mask_v=0.9)
    ahead, behind = _scene((0.0, 3.0), 0.82, 0.9), _scene((0.0, -3.0), 0.82, 0.9)
    patch, stats = clean_nadir(photo, depth, pose, rig, [ahead, behind])
    assert stats["riderShare"] > stats["detectorShare"] + 0.05
    assert _red(apply_patch(photo, patch)) < 0.03, stats


def test_a_patch_unlike_the_street_around_it_is_rejected() -> None:
    photo, depth, pose, rig = _scene((0.0, 0.0))
    img = cv2.resize(photo, (2048, 1024), interpolation=cv2.INTER_LINEAR).astype(np.float32)
    # Grown past the rider's edge, as clean_nadir does.
    hole = _grow(cv2.resize(rig.astype(np.uint8), (2048, 1024), interpolation=cv2.INTER_NEAREST) > 0)
    ring = (cv2.dilate(hole.astype(np.uint8), np.ones((25, 25), np.uint8)) > 0) & ~hole
    ring[: band_rows(1024)] = False
    street = cv2.resize(_scene((0.0, 0.0), rider_v=2.0)[0], (2048, 1024), interpolation=cv2.INTER_LINEAR).astype(np.float32)
    good = np.where(hole[..., None], street, img)
    assert "rejected" not in check_patch(img, good, hole, ring, 0.0)
    sky = good.copy()
    sky[hole & (np.arange(1024)[:, None] > 900)] = (250, 250, 255)  # a reflection of the sky
    assert check_patch(img, sky, hole, ring, 0.0)["rejected"]
    purple = np.where(hole[..., None], np.array([150, 90, 200], np.float32), img)
    assert check_patch(img, purple, hole, ring, 0.0)["rejected"]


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
    # No neighbours: the rider is filled in from the street around it.
    assert job["result"]["fallback"] and job["result"]["url"] == "/panos/n1/nadir.png"
    png = client.get("/panos/n1/nadir.png")
    assert png.status_code == 200
    img = cv2.imdecode(np.frombuffer(png.content, np.uint8), cv2.IMREAD_UNCHANGED)
    assert img.ndim == 3 and img.shape[2] == 4
    again = client.post("/nadir", data=form)  # stored: not made again
    assert again.status_code == 200 and again.json()["nadir"]["version"] == job["result"]["version"]
    # A rejected one serves no patch, and is not made again either.
    info = json.loads((tmp_path / "panos" / "n1" / "nadir.json").read_text())
    nadir_save(tmp_path / "panos" / "n1", np.zeros((1, 1, 4), np.uint8), {**info, "rejected": "worse than the blur"})
    assert not (tmp_path / "panos" / "n1" / "nadir.png").exists()
    assert client.get("/panos/n1/nadir.png?optional=1").status_code == 204
    assert client.post("/nadir", data=form).json()["nadir"]["rejected"] == "worse than the blur"


def test_a_patch_from_an_older_version_is_not_used_for_looks(tmp_path) -> None:  # noqa: ANN001
    app = create_app(Settings(data_dir=tmp_path, device_pref="cpu", cors_origins=[]), load_models=lambda: (FlatModel(), None))
    looks = app.state.looks
    d = tmp_path / "panos" / "n1"
    d.mkdir(parents=True)
    patch = np.zeros((1024 - band_rows(1024), 2048, 4), np.uint8)
    patch[..., 2] = 255
    patch[..., 3] = 255  # all red, fully over the photo
    cv2.imwrite(str(d / "nadir.png"), patch)
    photo = np.full((512, 1024, 3), 100, np.uint8)
    (d / "nadir.json").write_text(json.dumps({"version": "nadir-v1"}))
    assert np.array_equal(looks.without_rider("n1", photo), photo)
    from backend.pipeline.nadir import NADIR_VERSION

    (d / "nadir.json").write_text(json.dumps({"version": NADIR_VERSION}))
    assert looks.without_rider("n1", photo)[-1, 0, 0] == 255
