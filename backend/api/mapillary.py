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
from dataclasses import dataclass
from pathlib import Path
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


@dataclass(frozen=True)
class SfmCluster:
    id: str
    blob: bytes  # zlib OpenSfM reconstruction list
    captured_at_ms: int  # of the image asked for, to find its shot


def sfm_cluster(pano_id: str, cache_dir: Path) -> SfmCluster | None:
    """The image's `sfm_cluster` (Mapillary's reconstruction around it), cached in
    `cache_dir/<cluster id>.bin`; one cluster covers many neighbouring images. Image → cluster
    and capture time are cached in `clusters.json`, so later runs work offline. None when
    Mapillary has no reconstruction for the image."""
    index_path = cache_dir / "clusters.json"
    index: dict[str, Any] = json.loads(index_path.read_text()) if index_path.exists() else {}
    entry = index.get(pano_id)
    if not isinstance(entry, dict):
        q = urllib.parse.urlencode({"fields": "id,sfm_cluster,captured_at", "access_token": token()})
        meta = json.loads(_get(f"{GRAPH}/{pano_id}?{q}"))
        cluster = meta.get("sfm_cluster") or {}
        cid = cluster.get("id")
        cache_dir.mkdir(parents=True, exist_ok=True)
        if cid and not (cache_dir / f"{cid}.bin").exists():
            if not cluster.get("url"):
                # Seen 12-05: an id without a download URL. Not cached, so a later run retries.
                return None
            (cache_dir / f"{cid}.bin").write_bytes(_get(cluster["url"]))
        entry = {"cluster": cid, "capturedAt": meta.get("captured_at")}
        index[pano_id] = entry
        index_path.write_text(json.dumps(index, indent=1))
    cid = entry.get("cluster")
    if not cid or not (cache_dir / f"{cid}.bin").exists():
        return None
    return SfmCluster(cid, (cache_dir / f"{cid}.bin").read_bytes(), int(entry.get("capturedAt") or 0))


def original_bytes(pano_id: str) -> bytes:
    """The full-resolution original (Snow is finished on the photo at up to 4096 px)."""
    q = urllib.parse.urlencode({"fields": "thumb_original_url", "access_token": token()})
    url = json.loads(_get(f"{GRAPH}/{pano_id}?{q}")).get("thumb_original_url")
    if not url:
        raise RuntimeError(f"{pano_id}: no original URL")
    return _get(url)
