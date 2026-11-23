"""Content-addressed cache keys and the data/panos layout (see CLAUDE.md: cache keys)."""

from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path
from typing import Any

PANO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")  # same whitelist as the Vite pano store


def valid_pano_id(pano_id: str) -> bool:
    return bool(PANO_ID_RE.match(pano_id))


def sha1_bytes(data: bytes) -> str:
    return hashlib.sha1(data).hexdigest()


def cache_key(image_sha1: str, op: str, params: dict[str, Any], model_version: str) -> str:
    """sha1(image bytes, op, params, model version): identical inputs share one result."""
    payload = json.dumps(
        {"image": image_sha1, "op": op, "params": params, "model": model_version},
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha1(payload.encode()).hexdigest()


def pano_dir(data_dir: Path, pano_id: str) -> Path:
    if not valid_pano_id(pano_id):
        raise ValueError(f"Bad pano id: {pano_id!r}")
    return data_dir / "panos" / pano_id


def write_json_atomic(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, indent=2))
    tmp.replace(path)
