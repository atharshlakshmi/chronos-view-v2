"""Fit stored depth to Mapillary's reconstruction (Stage 6c A2) for the panos of a route.

    python -m backend.scripts.calibrate_depth                       # demo route → depth_cal.png
    python -m backend.scripts.calibrate_depth --no-local --out depth_calg.png

Needs depth.png for each pano (precompute_depth) and VITE_MAPILLARY_TOKEN for the first
download of each `sfm_cluster` (cached in data/eval/sfm/). Writes the calibrated depth next
to depth.png under --out (the app keeps reading depth.png until calibration is adopted) and
appends the fit statistics to data/eval/calibration.jsonl.
"""

from __future__ import annotations

import argparse
import json
import time

import cv2

from backend.api.cache import pano_dir
from backend.api.config import load_settings
from backend.api.mapillary import sfm_cluster
from backend.pipeline.calibrate import calibrate_depth
from backend.pipeline.depth import load_depth_png, save_depth_png
from backend.pipeline.sfm import Reconstruction, parse_reconstruction


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--route", default="demo")
    ap.add_argument("--out", default="depth_cal.png")
    ap.add_argument("--no-local", action="store_true", help="global model only")
    args = ap.parse_args()
    data_dir = load_settings().data_dir
    cache = data_dir / "eval" / "sfm"
    stops = json.loads((data_dir / "routes" / f"{args.route}.json").read_text())["stops"]
    recs: dict[str, Reconstruction] = {}
    log = data_dir / "eval" / "calibration.jsonl"
    for i, stop in enumerate(stops, 1):
        pid = stop["panoId"]
        depth_path = pano_dir(data_dir, pid) / "depth.png"
        if not depth_path.exists():
            print(f"[{i}] {pid}: no depth.png, skipped")
            continue
        got = sfm_cluster(pid, cache)
        if got is None:
            print(f"[{i}] {pid}: no sfm_cluster, skipped")
            continue
        cid, blob = got
        if cid not in recs:
            recs[cid] = max(parse_reconstruction(blob), key=lambda r: len(r.shots))
        rec = recs[cid]
        shot = rec.shot_at(stop["capturedAt"] / 1000)
        if shot is None:
            print(f"[{i}] {pid}: no shot at its capture time, skipped")
            continue
        rig_path = pano_dir(data_dir, pid) / "rig.png"
        rig = cv2.imread(str(rig_path), cv2.IMREAD_GRAYSCALE) > 127 if rig_path.exists() else None
        cal = calibrate_depth(load_depth_png(depth_path), rec.pose(shot, rec.reference[:2]), rec.points, rig, local=not args.no_local)
        if cal is None:
            print(f"[{i}] {pid}: too few points, skipped")
            continue
        save_depth_png(pano_dir(data_dir, pid) / args.out, cal.depth)
        record = {"time": time.strftime("%Y-%m-%dT%H:%M:%S"), "panoId": pid, "cluster": cid, "out": args.out, **cal.stats}
        with log.open("a") as f:
            f.write(json.dumps(record) + "\n")
        s = cal.stats
        print(
            f"[{i}] {pid}: {s['points']} pts, camera {s['cameraHeightM']} m, factor {s['medianFactor']}, "
            f"|log ratio| {s['residualBefore']} → {s['residualAfter']}"
        )


if __name__ == "__main__":
    main()
