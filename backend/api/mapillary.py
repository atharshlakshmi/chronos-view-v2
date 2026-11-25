"""Minimal Mapillary Graph API access for backend scripts and tours (token from .env).

Only used when the browser didn't supply an image: tours and precompute scripts fetch the
2048 px equirect thumbnail (the same size the app uses for previews and depth).
"""

from __future__ import annotations

import json
import os
import ssl
import urllib.parse
import urllib.request
from typing import Any

import certifi

GRAPH = "https://graph.mapillary.com"
_SSL = ssl.create_default_context(cafile=certifi.where())
META_FIELDS = (
    "id,captured_at,creator,sequence,is_pano,geometry,computed_geometry,"
    "compass_angle,computed_compass_angle,computed_rotation,thumb_2048_url"
)


class NoToken(RuntimeError):
    pass


def token() -> str:
    t = os.getenv("VITE_MAPILLARY_TOKEN", "")
    if not t or t.endswith("replace_me"):
        raise NoToken("No VITE_MAPILLARY_TOKEN in .env: can't fetch Mapillary images")
    return t


def _get(url: str) -> bytes:
    with urllib.request.urlopen(url, timeout=60, context=_SSL) as res:  # noqa: S310 (fixed hosts)
        return res.read()


def image_meta(pano_id: str) -> dict[str, Any]:
    q = urllib.parse.urlencode({"fields": META_FIELDS, "access_token": token()})
    return json.loads(_get(f"{GRAPH}/{pano_id}?{q}"))


def image_bytes(pano_id: str, meta: dict[str, Any] | None = None) -> bytes:
    url = (meta or image_meta(pano_id)).get("thumb_2048_url")
    if not url:
        raise RuntimeError(f"{pano_id}: no thumbnail URL")
    return _get(url)


def stop_from_meta(m: dict[str, Any]) -> dict[str, Any]:
    """Graph API image -> a tour stop (same fields the frontend sends)."""
    geom = (m.get("computed_geometry") or m["geometry"])["coordinates"]
    creator = (m.get("creator") or {}).get("username") or "unknown"
    heading = m.get("computed_compass_angle", m.get("compass_angle", 0.0))
    return {
        "panoId": str(m["id"]),
        "lat": geom[1],
        "lng": geom[0],
        "heading": float(heading or 0.0),
        "rotation": m.get("computed_rotation"),
        "capturedAt": m.get("captured_at"),
        "sequence": m.get("sequence"),
        "attribution": f"© {creator} / Mapillary, CC-BY-SA 4.0",
    }
