"""Precompute panoramic depth for a list of panos (e.g. the demo route) without the app.

    python -m backend.scripts.precompute_depth 984020397915259 1524947362563592 ...
    python -m backend.scripts.precompute_depth --file ids.txt        # whitespace-separated IDs
    python -m backend.scripts.precompute_depth --demo-route          # the demo stops in SPIKE_RESULTS.md
    python -m backend.scripts.precompute_depth --rig-only --all      # add rig.png to stored depth
    python -m backend.scripts.precompute_depth --calibrate --all     # fit stored depth to Mapillary's reconstruction

Images come from data/panos/<id>/equirect.jpg when exported, else Mapillary's 2048 px
thumbnail (needs VITE_MAPILLARY_TOKEN in .env). Results land in data/panos/<id>/depth.png,
the same cache the app reads, so a later walk uses depth with or without the backend.
Already computed panos are skipped (use --force to redo). Resumable: just run it again.
"""

from __future__ import annotations

import argparse
import os
import re
import sys
import time
from pathlib import Path

from backend.api.cache import pano_dir, valid_pano_id
from backend.api.calibration import SfmCalibrator
from backend.api.config import REPO_ROOT, load_settings
from backend.api.depth_service import DepthService
from backend.api.jobs import JobQueue
from backend.api.mapillary import image_bytes
from backend.api.main import _hf_models
from backend.eval.timing import TimingSink
from backend.pipeline.depth import DEPTH_PIPELINE_VERSION
from backend.pipeline.device import select_device

def demo_route_ids() -> list[str]:
    """The stop IDs listed under '## Demo route' in SPIKE_RESULTS.md (before its first ###)."""
    text = (REPO_ROOT / "SPIKE_RESULTS.md").read_text()
    section = text.split("## Demo route", 1)[1].split("\n## ", 1)[0]
    section = section.split("###", 1)[0]
    return re.findall(r"\b\d{12,20}\b", section)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("ids", nargs="*")
    ap.add_argument("--file", type=Path)
    ap.add_argument("--demo-route", action="store_true")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--all", action="store_true", help="every pano in data/panos with depth.png")
    ap.add_argument("--rig-only", action="store_true", help="only add the camera rig mask to stored depth")
    ap.add_argument("--calibrate", action="store_true", help="only fit stored depth to Mapillary's reconstruction")
    args = ap.parse_args()

    ids = list(args.ids)
    if args.file:
        ids += args.file.read_text().split()
    if args.demo_route:
        ids += demo_route_ids()
    if args.all:
        ids += sorted(p.parent.name for p in (load_settings().data_dir / "panos").glob("*/depth.png"))
    ids = list(dict.fromkeys(i for i in ids if valid_pano_id(i)))
    if not ids:
        ap.error("no pano IDs given")

    settings = load_settings()
    device = select_device(settings.device_pref)
    jobs = JobQueue()
    service = DepthService(
        settings.data_dir,
        jobs,
        _hf_models(settings, device),
        f"{DEPTH_PIPELINE_VERSION}|{settings.depth_model}|{settings.sky_model}",
        TimingSink(settings.data_dir / "eval" / "timings.jsonl", device.type),
        calibrator=SfmCalibrator(settings.data_dir),
    )
    token = os.getenv("VITE_MAPILLARY_TOKEN", "")
    print(f"{len(ids)} panos on {device.type}")
    failures = 0
    for n, pano_id in enumerate(ids, 1):
        t0 = time.perf_counter()
        try:
            if args.calibrate:
                info = service.ensure_calibrated(pano_id, force=args.force)
                cal = (info or {}).get("calibration") or {}
                status = "no depth (or calibrated without depth_raw.png: use --force on depth)" if info is None else (
                    f"skipped: {cal['skipped']}" if "skipped" in cal
                    else f"{cal['points']} points, |log ratio| {cal['residualBefore']} → {cal['residualAfter']}"
                )
                print(f"[{n}/{len(ids)}] {pano_id}: {status}")
                continue
            if args.rig_only:
                stored = pano_dir(settings.data_dir, pano_id) / "equirect.jpg"
                img = None if stored.exists() else image_bytes(pano_id) if token else None
                info = service.ensure_rig(pano_id, img)
                rig = (info or {}).get("rig")
                print(f"[{n}/{len(ids)}] {pano_id}: " + (f"rig {rig['fraction']:.0%}" if rig else "no depth"))
                continue
            if not args.force and service.info(pano_id):
                print(f"[{n}/{len(ids)}] {pano_id}: cached")
                continue
            stored = pano_dir(settings.data_dir, pano_id) / "equirect.jpg"
            if stored.exists():
                image = None
            elif token and not token.endswith("replace_me"):
                image = image_bytes(pano_id)
            else:
                raise RuntimeError("not exported and no VITE_MAPILLARY_TOKEN in .env")
            job, _ = service.request(pano_id, image, force=args.force)
            if job is not None:
                job = jobs.wait(job.id, timeout=900)
                if job.status != "done":
                    raise RuntimeError(job.error or job.status)
                stats = job.result["stats"] if job.result else {}
                print(
                    f"[{n}/{len(ids)}] {pano_id}: {time.perf_counter() - t0:.1f}s, "
                    f"sky {stats.get('sky_fraction', 0):.0%}, scale {stats.get('scale', 1):.2f}"
                )
        except Exception as err:  # noqa: BLE001 - report and continue with the rest
            failures += 1
            print(f"[{n}/{len(ids)}] {pano_id}: FAILED {err}", file=sys.stderr)
    jobs.shutdown()
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
