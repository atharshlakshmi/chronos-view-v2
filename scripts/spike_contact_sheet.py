"""Visual check for the coverage spike: one contact sheet per finalist city.

For each city's top multi-year spots (from data/spike/results.json) it fetches every year's
pano via the Mapillary Graph API and rolls each equirect so world yaw 0 (north) sits at the
centre column, using the convention yaw = heading + (u - 0.5) * 360 with
computed_compass_angle as heading. If the convention holds, buildings line up vertically
across years. Red line = north (centre), blue line = east (should be 1/4 width to the right).

    .venv/bin/python scripts/spike_contact_sheet.py "Seattle downtown" "San Francisco downtown"
"""

from __future__ import annotations

import io
import json
import os
import ssl
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

import certifi
from dotenv import load_dotenv
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.pipeline.geo import yaw_to_u  # noqa: E402

FIELDS = "id,captured_at,compass_angle,computed_compass_angle,camera_type,width,height,creator,thumb_1024_url,is_pano"
W, H = 768, 384
# python.org macOS builds ship without CA certs; use certifi's bundle.
SSL_CTX = ssl.create_default_context(cafile=certifi.where())


def graph(image_id: str, token: str) -> dict:
    qs = urllib.parse.urlencode({"fields": FIELDS, "access_token": token})
    with urllib.request.urlopen(f"https://graph.mapillary.com/{image_id}?{qs}", timeout=30, context=SSL_CTX) as r:
        return json.load(r)


def fetch_image(url: str) -> Image.Image:
    with urllib.request.urlopen(url, timeout=60, context=SSL_CTX) as r:
        return Image.open(io.BytesIO(r.read())).convert("RGB")


def roll_north_to_centre(img: Image.Image, heading: float) -> Image.Image:
    """Shift columns so that yaw 0 lands at u = 0.5."""
    w = img.width
    shift = round((0.5 - yaw_to_u(0.0, heading)) * w) % w
    out = Image.new("RGB", img.size)
    out.paste(img.crop((w - shift, 0, w, img.height)), (0, 0))
    out.paste(img.crop((0, 0, w - shift, img.height)), (shift, 0))
    return out


def sheet_for_spot(spot: dict, token: str) -> tuple[Image.Image, list[dict]]:
    rows: list[Image.Image] = []
    infos: list[dict] = []
    for year, image_id in sorted(spot["panoIdsByYear"].items()):
        if int(image_id) > 2**53:  # precision lost in the vector tile
            continue
        meta = graph(image_id, token)
        heading = meta.get("computed_compass_angle", meta.get("compass_angle"))
        if "thumb_1024_url" not in meta:
            continue
        img = fetch_image(meta["thumb_1024_url"]).resize((W, H))
        rolled = roll_north_to_centre(img, heading)
        d = ImageDraw.Draw(rolled)
        d.line([(W // 2, 0), (W // 2, H)], fill=(255, 40, 40), width=2)
        d.line([(3 * W // 4, 0), (3 * W // 4, H)], fill=(40, 120, 255), width=2)
        ts = datetime.fromtimestamp(meta["captured_at"] / 1000, tz=timezone.utc).strftime("%Y-%m-%d %H:%MZ")
        label = (
            f"{year}  {ts}  {meta.get('camera_type')}  {meta.get('width')}x{meta.get('height')}  "
            f"hdg {heading:.0f}  by {meta.get('creator', {}).get('username', '?')}"
        )
        d.rectangle([(0, 0), (W, 16)], fill=(0, 0, 0))
        d.text((4, 2), label, fill=(255, 255, 255))
        rows.append(rolled)
        infos.append({"year": year, "id": image_id, "heading": heading, **{k: meta.get(k) for k in ("camera_type", "width", "height")}})
    sheet = Image.new("RGB", (W, H * len(rows)))
    for i, r in enumerate(rows):
        sheet.paste(r, (0, i * H))
    return sheet, infos


def main() -> None:
    load_dotenv(ROOT / ".env")
    token = os.environ["VITE_MAPILLARY_TOKEN"].strip()
    results = json.loads((ROOT / "data/spike/results.json").read_text())["results"]
    wanted = sys.argv[1:] or [r["name"] for r in results[:4]]
    spots_per_city = int(os.getenv("SPOTS", "1"))
    out_dir = ROOT / "data/spike/sheets"
    out_dir.mkdir(parents=True, exist_ok=True)
    for city in (r for r in results if r["name"] in wanted):
        for k, spot in enumerate(city["topSpots"][:spots_per_city]):
            sheet, infos = sheet_for_spot(spot, token)
            path = out_dir / f"{city['name'].replace(' ', '_')}_{k}.jpg"
            sheet.save(path, quality=85)
            print(path, f"{spot['lat']:.5f},{spot['lng']:.5f}", json.dumps(infos))


if __name__ == "__main__":
    main()
