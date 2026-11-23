"""Depth pipeline on synthetic scenes with an analytic fake model (no weights needed)."""

from __future__ import annotations

from collections.abc import Sequence

import numpy as np
import pytest

from backend.pipeline.depth import (
    OUT_HEIGHT,
    OUT_WIDTH,
    SKY_M,
    VIEWS,
    Cancelled,
    compute_pano_depth,
    load_depth_png,
    save_depth_png,
)
from backend.pipeline.equirect import (
    View,
    directions_to_uv,
    equirect_directions,
    equirect_to_view,
    project_to_view,
    view_rays,
)


class SceneModel:
    """Returns the exact planar depth of an analytic scene for each view, in VIEWS order:
    a ground plane `height` below the camera inside a sphere of radius `far`."""

    max_depth = 80.0

    def __init__(self, height: float = 5.0, far: float = 30.0, scales: Sequence[float] | None = None):
        self.height, self.far = height, far
        self.scales = scales
        self.calls = 0

    def radial(self, d: np.ndarray) -> np.ndarray:
        n = d / np.linalg.norm(d, axis=-1, keepdims=True)
        down = n[..., 1]  # camera y points down
        t_ground = np.where(down > 1e-6, self.height / np.maximum(down, 1e-6), np.inf)
        return np.minimum(t_ground, self.far)

    def __call__(self, images: Sequence[np.ndarray]) -> list[np.ndarray]:
        out = []
        for _ in images:
            v = VIEWS[self.calls % len(VIEWS)]
            rays, factor = view_rays(v)
            planar = self.radial(rays) / factor
            if self.scales is not None:
                planar = planar * self.scales[self.calls % len(VIEWS)]
            out.append(planar.astype(np.float32))
            self.calls += 1
        return out


def _rgb() -> np.ndarray:
    return np.zeros((256, 512, 3), np.uint8)


def _lat_rows(lat_deg: float) -> int:
    return int(round((0.5 - lat_deg / 180) * OUT_HEIGHT - 0.5))


def test_equirect_view_roundtrip() -> None:
    # A view rendered from an equirect must show the pixel its centre ray points at.
    h, w = 64, 128
    img = np.zeros((h, w), np.float32)
    img[:, :] = np.arange(w)[None, :]  # column index
    v = View(90.0, 0.0, 60.0, 33)
    out = equirect_to_view(img, v)
    u, _ = directions_to_uv(view_rays(v)[0][16, 16])
    assert out[16, 16] == pytest.approx(u * w - 0.5, abs=0.05)


def test_projection_inverts_view_rays() -> None:
    v = View(-30.0, 20.0, 100.0, 101)
    rays, _ = view_rays(v)
    px, py, z = project_to_view(rays / np.linalg.norm(rays, axis=-1, keepdims=True), v)
    ys, xs = np.mgrid[0:101, 0:101]
    assert np.allclose(px, xs, atol=1e-6) and np.allclose(py, ys, atol=1e-6)
    assert (z > 0).all()


def test_equirect_directions_follow_convention() -> None:
    d = equirect_directions(8, 4)
    # Centre column (u = 0.5) looks forward (+z); top rows look up (−y).
    assert d[1, 4, 2] > 0.9 * np.cos(np.radians(22.5))
    assert d[0, 4, 1] < 0
    u, v = directions_to_uv(d)
    assert np.allclose(u, ((np.arange(8) + 0.5) / 8)[None, :])


def test_recovers_analytic_scene_without_seams() -> None:
    model = SceneModel(height=2.2, far=30.0)
    res = compute_pano_depth(_rgb(), model, camera_height_m=None)
    assert res.depth_m.shape == (OUT_HEIGHT, OUT_WIDTH)
    truth = model.radial(equirect_directions(OUT_WIDTH, OUT_HEIGHT))
    rel = np.abs(res.depth_m - truth) / truth
    # Away from the horizon kink (ground meets the far sphere) the fit is near exact.
    assert np.median(rel) < 0.01
    # No seam where u wraps: first and last columns agree.
    assert np.max(np.abs(np.log(res.depth_m[:, 0] / res.depth_m[:, -1]))) < 0.05


def test_aligns_per_view_scale_errors() -> None:
    rng = np.random.default_rng(1)
    scales = np.exp(rng.normal(0, 0.25, len(VIEWS)))
    model = SceneModel(height=2.2, far=30.0, scales=scales)
    res = compute_pano_depth(_rgb(), model, camera_height_m=None)
    truth = model.radial(equirect_directions(OUT_WIDTH, OUT_HEIGHT))
    ratio = np.log(res.depth_m / truth)
    # One global scale remains (the horizontal views' geometric mean); views agree with each other.
    assert np.std(ratio) < 0.03
    assert np.median(ratio) == pytest.approx(np.mean(np.log(scales[:8])), abs=0.03)


def test_ground_calibration_sets_camera_height() -> None:
    res = compute_pano_depth(_rgb(), SceneModel(height=6.0, far=60.0), camera_height_m=2.2)
    assert res.stats["model_camera_height_m"] == pytest.approx(6.0, rel=0.02)
    row = _lat_rows(-30)
    assert np.median(res.depth_m[row]) == pytest.approx(2.2 / np.sin(np.radians(30)), rel=0.03)


def test_sky_mask_goes_to_far() -> None:
    def sky(images: Sequence[np.ndarray]) -> list[np.ndarray]:
        # The fake sky segmenter needs the view: reuse the call order of the model.
        out = []
        for _ in images:
            v = VIEWS[sky.calls % len(VIEWS)]  # type: ignore[attr-defined]
            rays, _ = view_rays(v)
            n = rays / np.linalg.norm(rays, axis=-1, keepdims=True)
            out.append(n[..., 1] < -np.sin(np.radians(10)))  # more than 10° above the horizon
            sky.calls += 1  # type: ignore[attr-defined]
        return out

    sky.calls = 0  # type: ignore[attr-defined]
    res = compute_pano_depth(_rgb(), SceneModel(), sky, camera_height_m=None)
    assert np.all(res.depth_m[_lat_rows(45)] == pytest.approx(SKY_M))
    assert np.all(res.depth_m[_lat_rows(-30)] < 20)
    assert 0.3 < res.stats["sky_fraction"] < 0.5


def test_cancel_stops_early() -> None:
    with pytest.raises(Cancelled):
        compute_pano_depth(_rgb(), SceneModel(), cancelled=lambda: True)


def test_png_roundtrip(tmp_path) -> None:  # noqa: ANN001
    d = np.full((4, 8), 12.345, np.float32)
    d[0, 0] = 10_000  # beyond the sky value: clamped
    save_depth_png(tmp_path / "depth.png", d)
    back = load_depth_png(tmp_path / "depth.png")
    assert back[1, 1] == pytest.approx(12.345, abs=0.01)  # 1 cm steps
    assert back[0, 0] == pytest.approx(SKY_M)
