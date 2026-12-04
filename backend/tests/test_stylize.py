"""Look pipeline maths (no weights): params, seamless convs, depth control, relighting."""

from __future__ import annotations

import numpy as np
import pytest
import torch

from backend.pipeline.depth import SKY_M
from backend.pipeline.equirect import equirect_directions
from backend.pipeline.stylize import (
    BadParams,
    LookParams,
    PRESETS,
    Sun,
    control_image,
    default_scope,
    edges_image,
    region_strengths,
    up_vector,
    normals_from_depth,
    relight_init,
    shading_map,
    sun_vector,
    wrap_horizontally,
)

W, H = 256, 128


def street(width: int = W, height: int = H, wall_m: float = 6.0) -> np.ndarray:
    """Ground 2.2 m below the camera, a wall `wall_m` to the east (+x), sky above."""
    d = equirect_directions(width, height)
    depth = np.full((height, width), SKY_M, np.float32)
    down = d[..., 1] > 1e-3
    depth[down] = 2.2 / d[..., 1][down]
    east = d[..., 0] > 1e-3
    t_wall = np.where(east, wall_m / np.maximum(d[..., 0], 1e-6), np.inf)
    hit = east & (t_wall < depth) & ((-d[..., 1] * t_wall) < 10)
    depth[hit] = t_wall[hit]
    return depth


def test_params_validate_and_normalise() -> None:
    p = LookParams.from_dict({"preset": "snow", "sun": {"azimuth": 270.4, "elevation": 35.6}})
    assert p.sun == Sun(-90.0, 36.0)
    assert LookParams.from_dict(p.to_dict()) == p
    assert p.resolved[1] == 0.6
    custom = LookParams.from_dict({"prompt": "  a street on Mars ", "strength": 0.5})
    assert custom.prompt == "a street on Mars" and custom.resolved[1] == 0.5
    for bad in ({}, {"preset": "nope"}, {"prompt": "x", "strength": 2}, {"prompt": "x", "size": "8k"}):
        with pytest.raises(BadParams):
            LookParams.from_dict(bad)


def test_wrapped_conv_has_no_seam() -> None:
    torch.manual_seed(0)
    conv = torch.nn.Conv2d(3, 4, 3, padding=1)
    assert wrap_horizontally(torch.nn.Sequential(conv)) == 1
    assert wrap_horizontally(conv) == 0  # idempotent
    x = torch.rand(1, 3, 8, 16)
    with torch.no_grad():
        # Rolling the input around the horizon rolls the output: left and right edges are
        # treated as neighbours, exactly like any other column.
        a = torch.roll(conv(x), 5, dims=3)
        b = conv(torch.roll(x, 5, dims=3))
    assert torch.allclose(a, b, atol=1e-6)


def test_control_image_near_is_bright_and_sky_black() -> None:
    depth = street()
    c = control_image(depth, W, H)
    assert c.shape == (H, W, 3) and c.dtype == np.uint8
    assert c[5, 10, 0] == 0  # sky
    assert c[H - 5, 10, 0] > c[H // 2 + 5, 10, 0]  # ground at the feet is nearer


def test_normals_point_up_on_the_ground_and_west_on_the_wall() -> None:
    n = normals_from_depth(street())
    ground = n[int(H * 0.85), W // 8]  # well below the horizon, away from the wall
    assert ground[1] < -0.95  # camera y is down, so "up" is -y
    wall = n[H // 2 - 4, W * 3 // 4]  # looking east (lon 90°)
    assert wall[0] < -0.9


def test_two_sun_azimuths_give_opposite_shading() -> None:
    depth = street()
    wall = (slice(H // 2 - 8, H // 2 - 2), slice(W * 3 // 4 - 4, W * 3 // 4 + 4))
    lit, sky = shading_map(depth, Sun(-90.0, 20.0))  # sun in the west: faces the wall
    dark, _ = shading_map(depth, Sun(90.0, 20.0))  # sun behind the wall
    assert lit[wall].mean() > 0.8 and dark[wall].mean() < 0.05
    assert not lit[sky].any()
    assert np.allclose(sun_vector(Sun(0.0, 90.0)), [0, -1, 0], atol=1e-9)

    rgb = np.full((H, W, 3), 128, np.uint8)
    a = relight_init(rgb, depth, Sun(-90.0, 20.0)).astype(float)
    b = relight_init(rgb, depth, Sun(90.0, 20.0)).astype(float)
    assert a[wall].mean() > b[wall].mean() + 40


def test_weather_scope_validates_and_keeps_old_keys() -> None:
    p = LookParams.from_dict({"preset": "snow", "scope": "regions"})
    assert p.scope == "regions" and p.to_dict()["scope"] == "regions"
    # Looks made before scopes existed keep the same params dict (and cache key).
    assert "scope" not in LookParams.from_dict({"preset": "snow"}).to_dict()
    with pytest.raises(BadParams):
        LookParams.from_dict({"preset": "cyberpunk", "scope": "regions"})
    with pytest.raises(BadParams):
        LookParams.from_dict({"preset": "snow", "scope": "everything"})
    assert default_scope("snow", "") == "regions"
    assert default_scope("snow", "at dusk") is None
    assert default_scope("cyberpunk", "") is None
    assert default_scope(None, "rain") is None


def test_region_strengths_change_ground_and_sky_more_than_walls() -> None:
    depth = street()
    up_s, sky_s, rest_s = PRESETS["snow"].regions  # type: ignore[misc]
    m = region_strengths(depth, W, H, (up_s, sky_s, rest_s))
    ground = m[int(H * 0.85), W // 8]
    wall = m[H // 2 - 4, W * 3 // 4]
    sky = m[int(H * 0.1), W // 2]
    assert abs(ground - up_s) < 0.03 and abs(sky - sky_s) < 0.03 and abs(wall - rest_s) < 0.03
    # Seamless: across the edges it changes no more than between neighbouring columns
    # (this street's wall happens to end right at the seam).
    seam = np.abs(m[:, 0] - m[:, -1]).mean()
    inner = np.abs(m[:, 1] - m[:, 2]).mean()
    assert seam <= inner * 1.5 + 0.005


def test_up_vector_follows_a_tilted_camera() -> None:
    assert np.allclose(up_vector(street()), [0, -1, 0], atol=0.05)
    # Tilt the scene 20° about the camera's x axis: the ground normal turns with it.
    d = equirect_directions(W, H)
    a = np.radians(20)
    rot = np.array([[1, 0, 0], [0, np.cos(a), -np.sin(a)], [0, np.sin(a), np.cos(a)]])
    world = d @ rot.T  # camera direction -> level world direction
    depth = np.full((H, W), SKY_M, np.float32)
    down = world[..., 1] > 1e-3
    depth[down] = 2.2 / world[..., 1][down]
    up = up_vector(depth)
    expected = rot.T @ np.array([0, -1, 0])
    assert float(up @ expected) > 0.98


def test_edges_image_marks_outlines() -> None:
    rgb = np.zeros((64, 64, 3), np.uint8)
    rgb[16:48, 16:48] = 200
    e = edges_image(rgb)
    assert e.shape == (64, 64, 3) and e[:, :, 0].max() == 255
    assert e[32, 32, 0] == 0 and e[0, 0, 0] == 0


def test_engine_param() -> None:
    p = LookParams.from_dict({"preset": "snow", "engine": "hosted"})
    assert p.engine == "hosted" and p.to_dict()["engine"] == "hosted"
    # Local looks keep their old params dict (and cache key).
    assert "engine" not in LookParams.from_dict({"preset": "snow"}).to_dict()
    with pytest.raises(BadParams):
        LookParams.from_dict({"preset": "snow", "engine": "elsewhere"})
    # A typed look (12-01): hosted, with the prompt in the params (and so the cache key).
    typed = LookParams.from_dict({"prompt": "  a street on Mars ", "engine": "hosted"})
    assert typed.preset is None and typed.to_dict()["prompt"] == "a street on Mars"
    with pytest.raises(BadParams):
        LookParams.from_dict({"prompt": "x" * 301, "engine": "hosted"})
    assert len(PRESETS) == 10 and {"snow", "rainy-night", "cyberpunk", "watercolour"} <= set(PRESETS)


def test_every_preset_has_a_hosted_prompt() -> None:
    from backend.pipeline.hosted import KEEP, PROMPTS, prompt_for

    assert set(PROMPTS) == set(PRESETS)
    typed = prompt_for(None, " a foggy autumn morning ")
    assert "a foggy autumn morning." in typed and KEEP in typed
    assert prompt_for("snow", "ignored") == PROMPTS["snow"]
