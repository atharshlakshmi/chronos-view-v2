"""Warp-and-refine maths: poses, warping, colour lock, warp error (no models)."""

from __future__ import annotations

import numpy as np

from backend.pipeline.consistency import (
    Pose,
    colour_lock,
    refine_mask,
    rodrigues,
    splat_to,
    stop_pose,
    sun_in_image,
    warp_error,
    warp_to,
    world_to_cam,
)
from backend.pipeline.depth import SKY_M
from backend.pipeline.equirect import directions_to_uv, equirect_directions

W, H = 256, 128


def box_scene(pose: Pose, half: float = 12.0) -> np.ndarray:
    """Depth seen from `pose` inside a box of facades (±half m) with ground 2.2 m down."""
    dirs = equirect_directions(W, H) @ pose.world_to_cam  # world (ENU) directions
    o = pose.position
    t = np.full((H, W), np.inf)
    for axis in (0, 1):
        for wall in (-half, half):
            with np.errstate(divide="ignore", invalid="ignore"):
                tw = (wall - o[axis]) / dirs[..., axis]
            z = o[2] + tw * dirs[..., 2]
            ok = (tw > 0) & (z < 10)
            t = np.where(ok & (tw < t), tw, t)
    with np.errstate(divide="ignore", invalid="ignore"):
        tg = (-2.2 - o[2]) / dirs[..., 2]
    t = np.where((tg > 0) & (tg < t), tg, t)
    return np.where(np.isfinite(t), t, SKY_M).astype(np.float32)


def texture(pose: Pose) -> np.ndarray:
    """A world-fixed pattern seen from `pose`, so a correct warp reproduces it."""
    depth = box_scene(pose)
    pts = pose.position + (equirect_directions(W, H) @ pose.world_to_cam) * depth[..., None]
    v = (np.sin(pts[..., 0] * 1.3) + np.cos(pts[..., 1] * 1.7) + np.sin(pts[..., 2] * 2.1)) * 40 + 128
    img = np.repeat(v[..., None], 3, axis=2)
    img[depth >= SKY_M * 0.99] = (90, 140, 220)
    return np.clip(img, 0, 255).astype(np.uint8), depth


def test_heading_fallback_matches_frontend_convention() -> None:
    # Facing east: forward (camera z) is ENU east, right (x) is south.
    m = world_to_cam(90, None)
    assert np.allclose(m @ [1, 0, 0], [0, 0, 1], atol=1e-9)
    assert np.allclose(m @ [0, -1, 0], [1, 0, 0], atol=1e-9)
    assert np.allclose(m @ [0, 0, 1], [0, -1, 0], atol=1e-9)
    assert np.allclose(rodrigues([0, 0, 0]), np.eye(3))
    r = rodrigues([0.2, -0.4, 1.1])
    assert np.allclose(r @ r.T, np.eye(3), atol=1e-12)


def test_sun_in_image_matches_frontend() -> None:
    # Same cases as sunInImage in frontend/src/looks/looks.test.ts.
    m = world_to_cam(90, None)
    assert sun_in_image(90, 30, m) == (0, 30)
    assert sun_in_image(180, 10, m) == (90, 10)
    assert sun_in_image(270, 0, m)[0] == 180


def test_warp_reproduces_the_scene_from_another_stop() -> None:
    a = stop_pose((60.0, 25.0), 60.0, 25.0, 0.0, None)
    b = stop_pose((60.0, 25.0), 60.0, 25.0 + 4 / 55_600, 70.0, None)  # ~4 m east, turned
    assert abs(b.position[0] - 4) < 0.2
    a_rgb, a_depth = texture(a)
    b_rgb, b_depth = texture(b)
    warped, valid = warp_to(a_rgb, a_depth, a, b_depth, b, W, H)
    assert valid.mean() > 0.8
    err = np.abs(warped.astype(float) - b_rgb.astype(float)).mean(-1)
    assert np.median(err[valid]) < 6
    stats = warp_error(a_rgb, a_depth, a, b_rgb, b_depth, b, W, H)
    unrelated = warp_error(a_rgb, a_depth, a, 255 - b_rgb, b_depth, b, W, H)
    assert stats["warpError"] < unrelated["warpError"] / 4

    # Same pose: an identity warp.
    same, ok = warp_to(a_rgb, a_depth, a, a_depth, a, W, H)
    assert ok.mean() > 0.99 and np.abs(same.astype(int) - a_rgb.astype(int)).mean() < 2


def test_splat_renders_the_midpoint_from_both_stops() -> None:
    a = stop_pose((60.0, 25.0), 60.0, 25.0, 0.0, None)
    b = stop_pose((60.0, 25.0), 60.0, 25.0 + 4 / 55_600, 70.0, None)
    mid = Pose((a.position + b.position) / 2, a.world_to_cam)
    a_rgb, a_depth = texture(a)
    b_rgb, b_depth = texture(b)
    truth, truth_depth = texture(mid)
    sa = splat_to(a_rgb, a_depth, a, mid, W, H)
    sb = splat_to(b_rgb, b_depth, b, mid, W, H)
    above = int(H * (0.5 + 55 / 180))  # rows above -55°, as warp_error
    for s in (sa, sb):
        assert s.covered[:above].mean() > 0.97
        err = np.abs(s.rgb.astype(float) - truth.astype(float)).mean(-1)
        assert np.median(err[s.covered]) < 8
        solid = s.covered & (truth_depth < SKY_M * 0.99)
        assert np.median(np.abs(s.dist[solid] - truth_depth[solid]) / truth_depth[solid]) < 0.03
    # Same pose: identity, and an excluded region leaves a hole.
    same = splat_to(a_rgb, a_depth, a, a, W, H)
    assert same.covered.mean() > 0.99 and np.abs(same.rgb.astype(int) - a_rgb.astype(int)).mean() < 2
    rig = np.zeros((H, W), bool)
    rig[-20:] = True
    holed = splat_to(a_rgb, a_depth, a, a, W, H, exclude=rig)
    assert not holed.covered[-10:].any() and holed.covered[:-25].mean() > 0.99
    filled = splat_to(a_rgb, a_depth, a, mid, W, H, fill=2)
    assert filled.covered.mean() > sa.covered.mean()


def test_refine_mask_and_colour_lock() -> None:
    valid = np.ones((H, W), bool)
    valid[:, :40] = False
    m = refine_mask(valid)
    assert m[:, :35].min() > 0.99 and m[:, 120:].max() < 0.01

    rng = np.random.default_rng(1)
    ref = rng.integers(100, 200, (H, W, 3)).astype(np.uint8)
    img = (ref * 0.5).astype(np.uint8)
    locked = colour_lock(img, ref, amount=1.0)
    assert abs(locked.mean() - ref.mean()) < abs(img.mean() - ref.mean()) / 4


def test_directions_roundtrip_through_pose() -> None:
    p = Pose(np.zeros(3), rodrigues([0.1, 0.5, -0.3]))
    d = equirect_directions(8, 4)
    u, v = directions_to_uv((d @ p.world_to_cam) @ p.world_to_cam.T)
    assert np.allclose(u, (np.arange(8) + 0.5) / 8)
