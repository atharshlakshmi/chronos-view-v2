"""Walk consistency (Stage 6c): how much two neighbouring panos disagree mid-step.

    python -m backend.eval.walk_consistency                       # demo route, label "baseline"
    python -m backend.eval.walk_consistency --label calibrated --depth-file depth_cal.png
    python -m backend.eval.walk_consistency --frames 6            # also save A/B frame pairs

For each step A→B of a route, both panos are rendered from the walk's midpoint through their
own depth (`consistency.splat_to`, camera rig removed, cracks filled). Where both see a surface:

- doublingDeg: median shift between the two renders (dense optical flow, in degrees): the
  ghost a fade shows, whatever its cause (depth, pose or rotation error).
- popArea: share of those pixels shifted by more than POP_DEG: objects that visibly double or
  pop during the fade.
- slideDeg: median (step / 2)·|1/dA − 1/dB| in degrees: how far a surface slides during the
  step because the two depths disagree (the part shared geometry fixes directly).
- colourL1: mean |RGB| difference (0–255) after rendering, for reference.

doublingUp / doublingGround split the doubling at the horizon: above it are facades, poles and
signs (what visibly pops); below it is mostly ground, where small position errors between the
two panos show up as large shifts close to the camera.

Rows below −55° (the camera rig) are ignored, as in `warp_error`. The viewer also fits a
per-step depth ratio (depthAgree.ts); this measures the raw depth, which is what the shared
geometry of Stage 6c has to fix. Photos are cached in data/eval/walk/images (Mapillary
2048 px, CC-BY-SA; the depth was computed from the same image). Runs are appended to
data/eval/consistency.jsonl.
"""

from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from backend.api.cache import pano_dir
from backend.api.config import load_settings
from backend.api.mapillary import image_bytes
from backend.pipeline.consistency import Pose, Splat, splat_to, stop_pose
from backend.pipeline.depth import SKY_M, load_depth_png

WIDTH, HEIGHT = 1024, 512
POP_DEG = 1.0  # ≈ 3 px at 1024 wide; a shift this big reads as a double image
FILL = 2
RIG_LAT = -55.0


def load_photo(data_dir: Path, pano_id: str) -> np.ndarray:
    cache = data_dir / "eval" / "walk" / "images" / f"{pano_id}.jpg"
    if not cache.exists():
        exported = pano_dir(data_dir, pano_id) / "equirect.jpg"
        data = exported.read_bytes() if exported.exists() else image_bytes(pano_id)
        cache.parent.mkdir(parents=True, exist_ok=True)
        cache.write_bytes(data)
    bgr = cv2.imread(str(cache), cv2.IMREAD_COLOR)
    if bgr is None:
        raise ValueError(f"{cache} is not an image")
    return cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)


def load_rig(data_dir: Path, pano_id: str) -> np.ndarray | None:
    path = pano_dir(data_dir, pano_id) / "rig.png"
    mask = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE) if path.exists() else None
    return None if mask is None else mask > 127


def _flow_deg(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """Per-pixel shift between two renders, degrees (DIS optical flow on greyscale)."""
    dis = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)
    ga, gb = (cv2.cvtColor(x, cv2.COLOR_RGB2GRAY) for x in (a, b))
    flow = dis.calc(ga, gb, None)
    return np.linalg.norm(flow, axis=-1) * 360.0 / a.shape[1]


def compare(a: Splat, b: Splat, step_m: float) -> tuple[dict[str, float], np.ndarray]:
    h = a.dist.shape[0]
    lat = (0.5 - (np.arange(h) + 0.5) / h) * 180
    both = a.covered & b.covered & (lat > RIG_LAT)[:, None]
    solid = both & (a.dist < SKY_M * 0.99) & (b.dist < SKY_M * 0.99)
    shift = _flow_deg(a.rgb, b.rgb)
    shift[~solid] = 0
    if solid.mean() < 0.05:
        return {"overlap": round(float(both.mean()), 3)}, shift
    slide = np.degrees(step_m / 2 * np.abs(1 / a.dist[solid] - 1 / b.dist[solid]))
    up = solid & (lat > 0)[:, None]
    ground = solid & ~up

    def med(mask: np.ndarray) -> float:
        return round(float(np.median(shift[mask])), 3) if mask.sum() > 100 else float("nan")

    diff = np.abs(a.rgb.astype(np.float32) - b.rgb.astype(np.float32)).mean(-1)
    return {
        "doublingDeg": round(float(np.median(shift[solid])), 3),
        "doublingUp": med(up),
        "doublingGround": med(ground),
        "popArea": round(float((shift[solid] > POP_DEG).mean()), 4),
        "slideDeg": round(float(np.median(slide)), 3),
        "colourL1": round(float(diff[both].mean()), 2),
        "overlap": round(float(both.mean()), 3),
    }, shift


def save_frame(path: Path, a: Splat, b: Splat, shift: np.ndarray) -> None:
    heat = cv2.applyColorMap(np.clip(shift / (3 * POP_DEG) * 255, 0, 255).astype(np.uint8), cv2.COLORMAP_INFERNO)
    heat[~(a.covered & b.covered)] = 0
    rows = [cv2.cvtColor(a.rgb, cv2.COLOR_RGB2BGR), cv2.cvtColor(b.rgb, cv2.COLOR_RGB2BGR), heat]
    path.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(path), np.concatenate(rows, axis=0))


def run(route_id: str, label: str, depth_file: str, frames: int) -> dict[str, Any]:
    settings = load_settings()
    data_dir = settings.data_dir
    route = json.loads((data_dir / "routes" / f"{route_id}.json").read_text())
    stops = route["stops"]
    origin = (stops[0]["lat"], stops[0]["lng"])
    poses = [stop_pose(origin, s["lat"], s["lng"], s["heading"], s["rotation"]) for s in stops]
    pairs: list[dict[str, Any]] = []
    frame_every = max(1, (len(stops) - 1) // frames) if frames else 0
    for i in range(len(stops) - 1):
        ids = stops[i]["panoId"], stops[i + 1]["panoId"]
        depth_paths = [pano_dir(data_dir, p) / depth_file for p in ids]
        if not all(p.exists() for p in depth_paths):
            print(f"{i + 1}→{i + 2}: no {depth_file}, skipped")
            continue
        mid = Pose((poses[i].position + poses[i + 1].position) / 2, poses[i].world_to_cam)
        splats = [
            splat_to(
                load_photo(data_dir, p), load_depth_png(d), pose, mid, WIDTH, HEIGHT,
                exclude=load_rig(data_dir, p), fill=FILL,
            )
            for p, d, pose in zip(ids, depth_paths, (poses[i], poses[i + 1]))
        ]
        step = float(np.linalg.norm(poses[i + 1].position - poses[i].position))
        stats, shift = compare(*splats, step)
        pairs.append({"from": ids[0], "to": ids[1], "stepM": round(step, 2), **stats})
        print(f"{i + 1}→{i + 2} ({step:4.1f} m): " + "  ".join(f"{k} {v}" for k, v in stats.items()))
        if frame_every and i % frame_every == 0 and len([p for p in pairs if "frame" in p]) < frames:
            name = f"{label}_{i + 1:02d}-{i + 2:02d}.jpg"
            save_frame(data_dir / "eval" / "walk" / "frames" / name, *splats, shift)
            pairs[-1]["frame"] = name

    def mean(key: str) -> float:
        vals = [p[key] for p in pairs if key in p and not math.isnan(p[key])]
        return round(float(np.mean(vals)), 4) if vals else float("nan")

    summary = {k: mean(k) for k in ("doublingDeg", "doublingUp", "doublingGround", "popArea", "slideDeg", "colourL1", "overlap")}
    record = {
        "time": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "route": route_id,
        "label": label,
        "depthFile": depth_file,
        "size": [WIDTH, HEIGHT],
        "popDeg": POP_DEG,
        "steps": len(pairs),
        **summary,
        "pairs": pairs,
    }
    out = data_dir / "eval" / "consistency.jsonl"
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("a") as f:
        f.write(json.dumps(record) + "\n")
    print(f"{label}: {len(pairs)} steps  " + "  ".join(f"{k} {v}" for k, v in summary.items()))
    return record


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--route", default="demo")
    ap.add_argument("--label", default="baseline")
    ap.add_argument("--depth-file", default="depth.png")
    ap.add_argument("--frames", type=int, default=0, help="save this many A/B frame pairs")
    args = ap.parse_args()
    run(args.route, args.label, args.depth_file, args.frames)


if __name__ == "__main__":
    main()
