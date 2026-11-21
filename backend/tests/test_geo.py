import math

import pytest

from backend.pipeline import geo


def test_wrap_and_diff() -> None:
    assert geo.wrap_deg(-90) == 270
    assert geo.wrap_deg(360) == 0
    assert geo.angle_diff_deg(350, 10) == pytest.approx(20)
    assert geo.angle_diff_deg(10, 350) == pytest.approx(-20)


def test_haversine_one_degree_lat() -> None:
    assert geo.haversine_m(0, 0, 1, 0) == pytest.approx(111_195, abs=10)


def test_enu_matches_haversine() -> None:
    lat0, lng0 = 37.8703, -122.2595
    lat, lng = lat0 + 0.0007, lng0 - 0.0011
    x, y = geo.to_enu(lat0, lng0, lat, lng)
    assert x < 0 < y
    assert math.hypot(x, y) == pytest.approx(geo.haversine_m(lat0, lng0, lat, lng), abs=0.1)


def test_u_yaw_roundtrip() -> None:
    assert geo.u_to_yaw(0.5, 123) == 123
    assert geo.u_to_yaw(0.75, 0) == 90
    assert geo.u_to_yaw(0.25, 0) == 270
    for heading in (0, 45, 200, 359):
        for u in (0, 0.1, 0.5, 0.9, 0.999):
            assert geo.yaw_to_u(geo.u_to_yaw(u, heading), heading) == pytest.approx(u, abs=1e-9)


def test_suncalc_conversion() -> None:
    assert geo.suncalc_azimuth_to_bearing(0) == pytest.approx(180)
    assert geo.suncalc_azimuth_to_bearing(math.pi / 2) == pytest.approx(270)
    assert geo.suncalc_azimuth_to_bearing(-math.pi / 2) == pytest.approx(90)
