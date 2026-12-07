"""Redo the photo finish of stored hosted Snow looks from their saved model pictures
(`<key>.model.jpg`), e.g. after pipeline/snow.py changes, or to take the rider out of Snow
looks made before the pano had its nadir patch (Stage 4b C7). No model calls, no quota.

python -m backend.scripts.refinish_snow [pano ids...]   (default: every pano with one)
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
from dotenv import load_dotenv

from backend.api import mapillary
from backend.api.cache import write_json_atomic
from backend.api.config import load_settings
from backend.api.depth_service import decode_equirect
from backend.pipeline import nadir, snow
from backend.pipeline.depth import load_depth_png


def main() -> None:
    load_dotenv()
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("panos", nargs="*")
    a = ap.parse_args()
    root = Path(load_settings().data_dir) / "panos"
    raws = sorted(root.glob("*/looks/*.model.jpg"))
    if a.panos:
        raws = [r for r in raws if r.parts[-3] in a.panos]
    photos: dict[str, object] = {}
    for raw in raws:
        pid, key = raw.parts[-3], raw.name.removesuffix(".model.jpg")
        meta_path = raw.with_name(f"{key}.json")
        info = json.loads(meta_path.read_text())
        if info.get("params", {}).get("preset") != "snow":
            continue
        if pid not in photos:
            local = root / pid / "equirect.jpg"
            data = local.read_bytes() if local.exists() else mapillary.original_bytes(pid)
            photos[pid] = nadir.without_rider(root / pid, decode_equirect(data, snow.MAX_WIDTH))
        depth_png = root / pid / "depth.png"
        depth = load_depth_png(depth_png) if depth_png.exists() else None
        look = cv2.cvtColor(cv2.imread(str(raw)), cv2.COLOR_BGR2RGB)
        rgb, stats = snow.snow_on_photo(photos[pid], look, depth)  # type: ignore[arg-type]
        cv2.imwrite(str(raw.with_name(f"{key}.jpg")), cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 90])
        info["stats"] = {**info.get("stats", {}), **stats}
        write_json_atomic(meta_path, info)
        print(f"{pid} {key[:8]}: {stats}")


if __name__ == "__main__":
    main()
