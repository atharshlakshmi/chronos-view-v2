"""Timestamp plausibility check for the coverage spike.

For the multi-year spot panos in data/spike/results.json, computes the sun altitude at
captured_at (interpreted as UTC, as Mapillary documents) and the mean brightness of the
sky band of the thumbnail. "Night but bright" (sun < -6° and bright sky) means captured_at
is probably wrong (typically local time stored as UTC).

    .venv/bin/python scripts/spike_timestamps.py "Seattle downtown" "Berlin Mitte"
"""

from __future__ import annotations

import io
import json
import math
import os
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

import certifi
from dotenv import load_dotenv
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SSL_CTX = ssl.create_default_context(cafile=certifi.where())
BRIGHT_SKY = 110  # mean luma (0-255) of the top 30% of the pano


def sun_altitude_deg(when: datetime, lat: float, lng: float) -> float:
    """Approximate solar altitude (NOAA formulation, ~1° accuracy; fine for day/night)."""
    jd = when.timestamp() / 86400.0 + 2440587.5
    n = jd - 2451545.0
    L = math.radians((280.460 + 0.9856474 * n) % 360)
    g = math.radians((357.528 + 0.9856003 * n) % 360)
    lam = L + math.radians(1.915) * math.sin(g) + math.radians(0.020) * math.sin(2 * g)
    eps = math.radians(23.439 - 0.0000004 * n)
    ra = math.atan2(math.cos(eps) * math.sin(lam), math.cos(lam))
    dec = math.asin(math.sin(eps) * math.sin(lam))
    gmst = (18.697374558 + 24.06570982441908 * n) % 24
    ha = math.radians(gmst * 15 + lng) - ra
    phi = math.radians(lat)
    return math.degrees(math.asin(math.sin(phi) * math.sin(dec) + math.cos(phi) * math.cos(dec) * math.cos(ha)))


def graph(image_id: str, token: str) -> dict:
    qs = urllib.parse.urlencode({"fields": "id,captured_at,geometry,creator,thumb_256_url", "access_token": token})
    with urllib.request.urlopen(f"https://graph.mapillary.com/{image_id}?{qs}", timeout=30, context=SSL_CTX) as r:
        return json.load(r)


def sky_luma(url: str) -> float:
    with urllib.request.urlopen(url, timeout=30, context=SSL_CTX) as r:
        img = Image.open(io.BytesIO(r.read())).convert("L")
    band = img.crop((0, 0, img.width, int(img.height * 0.3)))
    hist = band.histogram()
    return sum(i * c for i, c in enumerate(hist)) / max(1, sum(hist))


def main() -> None:
    load_dotenv(ROOT / ".env")
    token = os.environ["VITE_MAPILLARY_TOKEN"].strip()
    results = json.loads((ROOT / "data/spike/results.json").read_text())["results"]
    wanted = sys.argv[1:] or [r["name"] for r in results[:4]]
    for city in (r for r in results if r["name"] in wanted):
        ids = {i for s in city["topSpots"] for i in s["panoIdsByYear"].values()}
        by_creator: dict[str, list[bool]] = defaultdict(list)
        bad_examples: list[str] = []
        unresolvable = 0
        for image_id in sorted(ids):
            # Vector-tile ids above 2^53 lose precision when decoded as JS numbers.
            if int(image_id) > 2**53:
                unresolvable += 1
                continue
            try:
                m = graph(image_id, token)
            except urllib.error.HTTPError:
                unresolvable += 1
                continue
            lng, lat = m["geometry"]["coordinates"]
            when = datetime.fromtimestamp(m["captured_at"] / 1000, tz=timezone.utc)
            alt = sun_altitude_deg(when, lat, lng)
            if "thumb_256_url" not in m:  # image exists but has no thumbnail (still processing or removed)
                unresolvable += 1
                continue
            luma = sky_luma(m["thumb_256_url"])
            implausible = alt < -6 and luma > BRIGHT_SKY
            creator = m.get("creator", {}).get("username", "?")
            by_creator[creator].append(implausible)
            if implausible:
                bad_examples.append(f"{image_id} {when:%Y-%m-%d %H:%MZ} sun {alt:.0f}° luma {luma:.0f} ({creator})")
        total = sum(len(v) for v in by_creator.values())
        bad = sum(sum(v) for v in by_creator.values())
        print(f"\n### {city['name']}: {bad}/{total} implausible (night timestamp, daylight image); {unresolvable} ids unresolvable")
        for creator, flags in sorted(by_creator.items(), key=lambda kv: -len(kv[1])):
            print(f"  {creator:24s} {sum(flags)}/{len(flags)}")
        for line in bad_examples[:5]:
            print("  e.g.", line)


if __name__ == "__main__":
    main()
