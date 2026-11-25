"""The Python sun mirrors suncalc (frontend): values from suncalc 1.9.0 in Node."""

from __future__ import annotations

import pytest

from backend.pipeline.sun import sun_position


def test_matches_suncalc() -> None:
    bearing, altitude = sun_position(1777983240, 60.16786, 24.95529)  # 2026-05-05 12:14 UTC
    assert bearing == pytest.approx(218.52510210477004, abs=1e-6)
    assert altitude == pytest.approx(41.23866478111706, abs=1e-6)
