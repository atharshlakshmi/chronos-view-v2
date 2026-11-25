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
    Sun,
    control_image,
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
