"""Generate a route's looks ahead of time, so the demo walks instantly and offline.

    python -m backend.scripts.precompute_route --make-demo                # data/routes/demo.json
    python -m backend.scripts.precompute_route demo --presets snow rainy-night
    python -m backend.scripts.precompute_route demo --presets all --layers all --shard 1/2

Each (preset, layer) pair is one tour job (layers: baseline, warp, warp+colour). Resumable:
finished stops are skipped, so just run it again. --shard i/n takes every n-th pair, to
split the work across machines (then copy data/panos/*/looks/ and data/routes/ across).
The sun for every stop is the first stop's capture-time sun unless --no-sun. Mean warp
errors per run go to data/eval/tours.jsonl (lower = steadier walk).
"""

from __future__ import annotations

import argparse
import json
import sys
import time

from backend.api import mapillary
from backend.api.config import load_settings
from backend.api.depth_service import DepthService
from backend.api.jobs import JobQueue
from backend.api.looks_service import LooksService
from backend.api.main import _hf_models, _hf_stylizer
from backend.api.tour_service import TourService
from backend.eval.timing import TimingSink
from backend.pipeline.depth import DEPTH_PIPELINE_VERSION
from backend.pipeline.device import select_device
from backend.pipeline.stylize import PRESETS
from backend.pipeline.sun import sun_position
from backend.scripts.precompute_depth import demo_route_ids

LAYERS = {"baseline": None, "warp": "warp", "warp+colour": "warp+colour"}


def capture_sun(stop: dict) -> dict | None:
    """The sun at the stop's recorded capture time (Mapillary ms timestamp), if up."""
    if not stop.get("capturedAt"):
        return None
    bearing, altitude = sun_position(int(stop["capturedAt"]) / 1000, stop["lat"], stop["lng"])
    return {"bearing": round(bearing), "altitude": round(altitude)} if altitude > 2 else None


def make_demo(settings) -> None:  # noqa: ANN001
    stops = [mapillary.stop_from_meta(mapillary.image_meta(i)) for i in demo_route_ids()]
    route = {
        "id": "demo",
        "name": f"Helsinki Market Square (demo, {len(stops)} stops)",
        "createdAt": time.time(),
        "stops": stops,
        "looks": [],
    }
    path = settings.data_dir / "routes" / "demo.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    old = json.loads(path.read_text()) if path.exists() else {}
    # Only tours made for exactly these stops (a tour of another stop list would show gaps).
    ids = {s["panoId"] for s in stops}
    route["looks"] = [l for l in old.get("looks", []) if set(l.get("stops", {})) == ids]
    path.write_text(json.dumps(route, indent=2))
    print(f"wrote {path} ({len(stops)} stops)")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("route", nargs="?", default="demo")
    ap.add_argument("--make-demo", action="store_true", help="(re)build data/routes/demo.json")
    ap.add_argument("--presets", nargs="+", default=["snow"])
    ap.add_argument("--layers", nargs="+", default=["warp"])
    ap.add_argument("--size", default="standard", choices=["standard", "preview"])
    ap.add_argument("--stops", type=int, default=0, help="only the first N stops")
    ap.add_argument("--no-sun", action="store_true")
    ap.add_argument("--shard", default="1/1")
    args = ap.parse_args()

    settings = load_settings()
    if args.make_demo:
        make_demo(settings)
        if args.presets == ["snow"] and len(sys.argv) <= 2:
            return 0
    presets = list(PRESETS) if args.presets == ["all"] else args.presets
    layers = list(LAYERS) if args.layers == ["all"] else args.layers
    for p in presets:
        if p not in PRESETS:
            ap.error(f"unknown preset {p}")
    for la in layers:
        if la not in LAYERS:
            ap.error(f"unknown layer {la}")
    i, n = (int(x) for x in args.shard.split("/"))
    pairs = [(p, la) for p in presets for la in layers][i - 1 :: n]

    device = select_device(settings.device_pref)
    jobs = JobQueue()
    timings = TimingSink(settings.data_dir / "eval" / "timings.jsonl", device.type)
    depth = DepthService(
        settings.data_dir,
        jobs,
        _hf_models(settings, device),
        f"{DEPTH_PIPELINE_VERSION}|{settings.depth_model}|{settings.sky_model}",
        timings,
    )
    looks = LooksService(
        settings.data_dir,
        jobs,
        depth,
        _hf_stylizer(settings, device),
        f"{settings.style_model}|{settings.style_controlnet}",
        timings,
    )
    tours = TourService(settings.data_dir, jobs, looks)
    route = tours.route(args.route)
    if route is None:
        ap.error(f"no data/routes/{args.route}.json (try --make-demo)")
    if args.stops:
        route = {**route, "stops": route["stops"][: args.stops]}
    sun = None if args.no_sun else capture_sun(route["stops"][0])
    print(f"{len(pairs)} runs on {device.type}; {len(route['stops'])} stops; sun {sun}")
    failures = 0
    for preset, layer in pairs:
        t0 = time.time()
        job = tours.request(
            {
                "route": route,
                "vibe": {"preset": preset, "size": args.size, "sun": sun},
                "consistency": LAYERS[layer],
            },
            save=False,
        )
        last = ""
        while (j := jobs.get(job.id)) and j.status in ("queued", "running"):
            if j.message != last:
                last = j.message
                print(f"  {preset}/{layer}: {j.progress:.0%} {j.message}", end="\r", flush=True)
            time.sleep(0.5)
        j = jobs.get(job.id)
        if j is None or j.status != "done":
            failures += 1
            print(f"\n{preset}/{layer}: {j.status if j else '?'} {j.error if j else ''}", file=sys.stderr)
            continue
        r = j.result or {}
        print(
            f"\n{preset}/{layer}: {len(r.get('stops', {}))} stops, {len(r.get('failed', {}))} failed, "
            f"mean warp error {r.get('meanWarpError')}, {time.time() - t0:.0f}s"
        )
    jobs.shutdown()
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
