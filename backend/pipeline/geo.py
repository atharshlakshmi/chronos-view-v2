"""Python mirror of frontend/src/core/geo.ts. Keep the two in sync (both have tests).

Yaw 0 = north, clockwise positive. Equirect column u maps to yaw heading + (u - 0.5)*360.
suncalc azimuth (radians, from south, westward) → bearing = azimuth_deg + 180.
"""

from __future__ import annotations

import math

EARTH_RADIUS_M = 6_371_008.8


def wrap_deg(deg: float) -> float:
    r = deg % 360.0
    return 0.0 if r == 0 else r


def angle_diff_deg(a: float, b: float) -> float:
    d = wrap_deg(b - a)
    return d - 360.0 if d > 180.0 else d


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lng2 - lng1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(min(1.0, math.sqrt(h)))


def to_enu(lat0: float, lng0: float, lat: float, lng: float) -> tuple[float, float]:
    lat_mid = math.radians((lat0 + lat) / 2)
    x = math.radians(lng - lng0) * EARTH_RADIUS_M * math.cos(lat_mid)
    y = math.radians(lat - lat0) * EARTH_RADIUS_M
    return x, y


def u_to_yaw(u: float, heading_deg: float) -> float:
    return wrap_deg(heading_deg + (u - 0.5) * 360.0)


def yaw_to_u(yaw_deg: float, heading_deg: float) -> float:
    u = wrap_deg(yaw_deg - heading_deg) / 360.0 + 0.5
    return u - 1.0 if u >= 1.0 else u


def suncalc_azimuth_to_bearing(azimuth_rad: float) -> float:
    return wrap_deg(math.degrees(azimuth_rad) + 180.0)
