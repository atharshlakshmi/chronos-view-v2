"""Walk consistency (Stage 6c): how much two neighbouring panos disagree mid-step.

    python -m backend.eval.walk_consistency                       # demo route, label "baseline"
    python -m backend.eval.walk_consistency --label calibrated --depth-file depth_cal.png
    python -m backend.eval.walk_consistency --frames 6            # also save A/B frame pairs

For each step A→B of a route, both panos are rendered from the walk's midpoint through their
own depth (`consistency.splat_to`, camera rig removed, cracks filled). Then distinct corners
of A's render are tracked into B's (pyramidal Lucas–Kanade, kept only when tracking back
lands within FB_PX of the start, so repetitive cobblestones can't fake a match):

- doublingDeg: median shift of the tracked corners (degrees): the ghost a fade shows,
  whatever its cause (depth, pose or rotation error).
- popArea: share of tracked corners shifted by more than POP_DEG: things that visibly double.
- slideDeg: median (step / 2)·|1/dA − 1/dB| in degrees over all pixels both see: how far
  surfaces slide during the step because the two depths *disagree*. Depth that is wrong the
  same way in both panos still doubles (each is moved half a step from its own centre), so
  slide can be small while doubling is large.
- colourL1: mean |RGB| difference (0–255) after rendering, for reference.

doublingUp / doublingGround split the doubling at the horizon (facades, poles and signs above;
mostly ground below). Dense optical flow was used first and dropped: on cobblestones it
reported ~1.7° where checked corners moved 0.66°.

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
FB_PX = 0.5
MAX_CORNERS = 3000
FILL = 2
OVERSAMPLE = 4  # dense enough that magnified near ground has no cracks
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


def track(a: np.ndarray, b: np.ndarray, mask: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Corners of `a` inside `mask` → (positions (N, 2) x/y in px, shifts in degrees) of the
    ones that track into `b` and back consistently."""
    ga, gb = (cv2.cvtColor(x, cv2.COLOR_RGB2GRAY) for x in (a, b))
    pts = cv2.goodFeaturesToTrack(ga, MAX_CORNERS, 0.01, 5, mask=mask.astype(np.uint8) * 255)
    if pts is None:
        return np.zeros((0, 2)), np.zeros(0)
    lk = {"winSize": (21, 21), "maxLevel": 4}
    fwd, ok1, _ = cv2.calcOpticalFlowPyrLK(ga, gb, pts, None, **lk)
    back, ok2, _ = cv2.calcOpticalFlowPyrLK(gb, ga, fwd, None, **lk)
    good = (ok1.ravel() == 1) & (ok2.ravel() == 1) & (np.linalg.norm(back - pts, axis=-1).ravel() < FB_PX)
    shift = np.linalg.norm(fwd - pts, axis=-1).ravel() * 360.0 / a.shape[1]
    return pts.reshape(-1, 2)[good], shift[good]


def compare(a: Splat, b: Splat, step_m: float) -> tuple[dict[str, float], tuple[np.ndarray, np.ndarray]]:
    h = a.dist.shape[0]
    lat = (0.5 - (np.arange(h) + 0.5) / h) * 180
    both = a.covered & b.covered & (lat > RIG_LAT)[:, None]
    solid = both & (a.dist < SKY_M * 0.99) & (b.dist < SKY_M * 0.99)
    pts, shift = track(a.rgb, b.rgb, solid)
    if solid.mean() < 0.05 or len(shift) < 50:
        return {"overlap": round(float(both.mean()), 3)}, (pts, shift)
    slide = np.degrees(step_m / 2 * np.abs(1 / a.dist[solid] - 1 / b.dist[solid]))
    up = lat[np.clip(pts[:, 1].astype(int), 0, h - 1)] > 0

    def med(sel: np.ndarray) -> float:
        return round(float(np.median(shift[sel])), 3) if sel.sum() >= 20 else float("nan")

    diff = np.abs(a.rgb.astype(np.float32) - b.rgb.astype(np.float32)).mean(-1)
    return {
        "doublingDeg": round(float(np.median(shift)), 3),
        "doublingUp": med(up),
        "doublingGround": med(~up),
        "popArea": round(float((shift > POP_DEG).mean()), 4),
        "corners": int(len(shift)),
        "slideDeg": round(float(np.median(slide)), 3),
        "colourL1": round(float(diff[both].mean()), 2),
        "overlap": round(float(both.mean()), 3),
    }, (pts, shift)


def save_frame(path: Path, a: Splat, b: Splat, tracks: tuple[np.ndarray, np.ndarray]) -> None:
    """Render from A, render from B, and A's render with tracked corners coloured by shift
    (dark: none, yellow: ≥ 3 × POP_DEG)."""
    marked = cv2.cvtColor(a.rgb, cv2.COLOR_RGB2BGR) // 2
    pts, shift = tracks
    level = np.clip(shift / (3 * POP_DEG) * 255, 0, 255).astype(np.uint8)
    colours = cv2.applyColorMap(level.reshape(-1, 1), cv2.COLORMAP_INFERNO).reshape(-1, 3)
    for (x, y), c in zip(pts, colours):
        cv2.circle(marked, (int(x), int(y)), 3, tuple(int(v) for v in c), -1)
    rows = [cv2.cvtColor(a.rgb, cv2.COLOR_RGB2BGR), cv2.cvtColor(b.rgb, cv2.COLOR_RGB2BGR), marked]
    path.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(path), np.concatenate(rows, axis=0))


def route_poses(data_dir: Path, stops: list[dict[str, Any]], which: str = "app") -> list[Pose]:
    """Stop poses in the route's ENU frame. "app": as the viewer places panos (computed
    lat/lng + computed_rotation, camera at z = 0). "sfm": the shots of Mapillary's
    reconstruction (with height), falling back to "app" for a stop without one."""
    origin = (stops[0]["lat"], stops[0]["lng"])
    app = [stop_pose(origin, s["lat"], s["lng"], s["heading"], s["rotation"]) for s in stops]
    if which == "app":
        return app
    from backend.api.mapillary import sfm_cluster
    from backend.pipeline.sfm import Reconstruction, parse_reconstruction

    recs: dict[str, Reconstruction] = {}
    out = []
    for stop, fallback in zip(stops, app):
        got = sfm_cluster(stop["panoId"], data_dir / "eval" / "sfm")
        if got is None:
            out.append(fallback)
            continue
        if got.id not in recs:
            recs[got.id] = max(parse_reconstruction(got.blob), key=lambda r: len(r.shots))
        shot = recs[got.id].shot_at(got.captured_at_ms / 1000)
        out.append(fallback if shot is None else recs[got.id].pose(shot, origin))
    return out


def run(route_id: str, label: str, depth_file: str, frames: int, poses_from: str = "app") -> dict[str, Any]:
    settings = load_settings()
    data_dir = settings.data_dir
    route = json.loads((data_dir / "routes" / f"{route_id}.json").read_text())
    stops = route["stops"]
    poses = route_poses(data_dir, stops, poses_from)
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
                exclude=load_rig(data_dir, p), fill=FILL, oversample=OVERSAMPLE,
            )
            for p, d, pose in zip(ids, depth_paths, (poses[i], poses[i + 1]))
        ]
        step = float(np.linalg.norm(poses[i + 1].position - poses[i].position))
        stats, tracks = compare(*splats, step)
        pairs.append({"from": ids[0], "to": ids[1], "stepM": round(step, 2), **stats})
        print(f"{i + 1}→{i + 2} ({step:4.1f} m): " + "  ".join(f"{k} {v}" for k, v in stats.items()))
        if frame_every and i % frame_every == 0 and len([p for p in pairs if "frame" in p]) < frames:
            name = f"{label}_{i + 1:02d}-{i + 2:02d}.jpg"
            save_frame(data_dir / "eval" / "walk" / "frames" / name, *splats, tracks)
            pairs[-1]["frame"] = name

    def mean(key: str) -> float:
        vals = [p[key] for p in pairs if key in p and not math.isnan(p[key])]
        return round(float(np.mean(vals)), 4) if vals else float("nan")

    summary = {k: mean(k) for k in ("doublingDeg", "doublingUp", "doublingGround", "popArea", "corners", "slideDeg", "colourL1", "overlap")}
    record = {
        "time": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "route": route_id,
        "label": label,
        "depthFile": depth_file,
        "poses": poses_from,
        "size": [WIDTH, HEIGHT],
        "oversample": OVERSAMPLE,
        "popDeg": POP_DEG,
        "metric": "klt-fb",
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
    ap.add_argument("--poses", choices=("app", "sfm"), default="app", help="app = as the viewer; sfm = reconstruction shots")
    args = ap.parse_args()
    run(args.route, args.label, args.depth_file, args.frames, args.poses)


if __name__ == "__main__":
    main()
