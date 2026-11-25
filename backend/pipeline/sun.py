"""Sun position, ported from suncalc.js getPosition (the frontend uses suncalc 1.9.0).

Returns (bearing, altitude) in degrees with the project convention: bearing = suncalc
azimuth + 180 (0 = north, clockwise).
"""

from __future__ import annotations

import math

_RAD = math.pi / 180
_DAY_MS = 86_400_000
_J1970 = 2_440_588
_J2000 = 2_451_545
_E = _RAD * 23.4397  # obliquity of the Earth


def _to_days(ts_seconds: float) -> float:
    return ts_seconds * 1000 / _DAY_MS - 0.5 + _J1970 - _J2000


def _right_ascension(l: float, b: float) -> float:  # noqa: E741
    return math.atan2(math.sin(l) * math.cos(_E) - math.tan(b) * math.sin(_E), math.cos(l))


def _declination(l: float, b: float) -> float:  # noqa: E741
    return math.asin(math.sin(b) * math.cos(_E) + math.cos(b) * math.sin(_E) * math.sin(l))


def sun_position(ts_seconds: float, lat: float, lng: float) -> tuple[float, float]:
    lw, phi, d = _RAD * -lng, _RAD * lat, _to_days(ts_seconds)
    m = _RAD * (357.5291 + 0.98560028 * d)
    c = _RAD * (1.9148 * math.sin(m) + 0.02 * math.sin(2 * m) + 0.0003 * math.sin(3 * m))
    ecl = m + c + _RAD * 102.9372 + math.pi
    dec, ra = _declination(ecl, 0), _right_ascension(ecl, 0)
    h = _RAD * (280.16 + 360.9856235 * d) - lw - ra
    azimuth = math.atan2(math.sin(h), math.cos(h) * math.sin(phi) - math.tan(dec) * math.cos(phi))
    altitude = math.asin(math.sin(phi) * math.sin(dec) + math.cos(phi) * math.cos(dec) * math.cos(h))
    return (math.degrees(azimuth) + 180) % 360, math.degrees(altitude)
