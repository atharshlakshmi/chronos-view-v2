"""Stage 6c A1 spike: is Mapillary's own reconstruction good enough to anchor our depth?

    python -m backend.scripts.spike_sfm            # demo route; needs depth and the token

For every stop: find its shot in the image's `sfm_cluster` (by capture time), then compare
- pose: rotation angle and horizontal offset between the shot and the pose we use today
  (computed_rotation + computed_geometry, camera at z = 0);
- alignment: project the 3D points into the photo with each pose and compare the point
  colours with the photo (median |RGB|; a shuffled control shows what "unaligned" looks like);
- depth: distance of each point / our monocular depth at that pixel (1 = agree).
Also the camera height above the local ground points (our depth assumes 2.2 m).
Writes data/eval/sfm/spike.json and overlay images in data/eval/sfm/overlays/.
"""

from __future__ import annotations

import json
import urllib.parse
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from backend.api.cache import pano_dir
from backend.api.config import load_settings
from backend.api.mapillary import GRAPH, _get, token
from backend.eval.walk_consistency import load_photo
from backend.pipeline.consistency import Pose, stop_pose
from backend.pipeline.depth import SKY_M, load_depth_png
from backend.pipeline.equirect import directions_to_uv
from backend.pipeline.sfm import Reconstruction, parse_reconstruction

MAX_DIST_M = 60.0
OVERLAYS = (0, 7, 13)


def fetch_cluster(cache: Path, pano_id: str) -> tuple[str, bytes]:
    q = urllib.parse.urlencode({"fields": "id,sfm_cluster", "access_token": token()})
    meta = json.loads(_get(f"{GRAPH}/{pano_id}?{q}"))
    cluster = meta.get("sfm_cluster") or {}
    if not cluster:
        raise RuntimeError(f"{pano_id}: no sfm_cluster")
    path = cache / f"{cluster['id']}.bin"
    if not path.exists():
        cache.mkdir(parents=True, exist_ok=True)
        path.write_bytes(_get(cluster["url"]))
    return cluster["id"], path.read_bytes()


def project(points: np.ndarray, pose: Pose, width: int, height: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    q = (points - pose.position) @ pose.world_to_cam.T
    dist = np.linalg.norm(q, axis=-1)
    u, v = directions_to_uv(q)
    col = np.minimum((u * width).astype(int), width - 1)
    row = np.minimum((v * height).astype(int), height - 1)
    return dist, row, col


def colour_error(points_rgb: np.ndarray, photo: np.ndarray, row: np.ndarray, col: np.ndarray) -> float:
    return float(np.median(np.abs(photo[row, col].astype(float) - points_rgb.astype(float)).mean(-1)))


def angle_deg(a: np.ndarray, b: np.ndarray) -> float:
    c = (np.trace(a @ b.T) - 1) / 2
    return float(np.degrees(np.arccos(np.clip(c, -1, 1))))


def main() -> None:
    settings = load_settings()
    data_dir = settings.data_dir
    cache = data_dir / "eval" / "sfm"
    route = json.loads((data_dir / "routes" / "demo.json").read_text())
    stops = route["stops"]
    origin = (stops[0]["lat"], stops[0]["lng"])
    recs: dict[str, Reconstruction] = {}
    rng = np.random.default_rng(0)
    rows: list[dict[str, Any]] = []
    for i, stop in enumerate(stops):
        pid = stop["panoId"]
        cid, blob = fetch_cluster(cache, pid)
        if cid not in recs:
            parsed = parse_reconstruction(blob)
            recs[cid] = max(parsed, key=lambda r: len(r.shots))
        rec = recs[cid]
        shot = rec.shot_at(stop["capturedAt"] / 1000)
        if shot is None:
            rows.append({"stop": i + 1, "panoId": pid, "cluster": cid, "shot": None})
            print(f"{i + 1:2d} {pid}: no shot at its capture time")
            continue
        ours = stop_pose(origin, stop["lat"], stop["lng"], stop["heading"], stop["rotation"])
        sfm = rec.pose(shot, origin)
        photo = load_photo(data_dir, pid)
        h, w = photo.shape[:2]
        depth = cv2.resize(load_depth_png(pano_dir(data_dir, pid) / "depth.png"), (w, h), interpolation=cv2.INTER_NEAREST)

        dist, row, col = project(rec.points, sfm, w, h)
        near = (dist > 1.0) & (dist < MAX_DIST_M)
        pts_rgb = rec.colours[near]
        c_sfm = colour_error(pts_rgb, photo, row[near], col[near])
        _, row_o, col_o = project(rec.points + [0, 0, sfm.position[2]], ours, w, h)
        c_ours = colour_error(pts_rgb, photo, row_o[near], col_o[near])
        c_shuffled = colour_error(pts_rgb, photo, rng.permutation(row[near]), rng.permutation(col[near]))

        d = depth[row[near], col[near]]
        solid = d < SKY_M * 0.99
        ratio = dist[near][solid] / d[solid]
        log_r = np.log(ratio)
        horiz = np.linalg.norm((rec.points[:, :2] - sfm.position[:2]), axis=-1)
        below = (horiz < 4.0) & (rec.points[:, 2] < sfm.position[2] - 0.5)
        height = float(np.median(sfm.position[2] - rec.points[below, 2])) if below.sum() > 20 else float("nan")

        r = {
            "stop": i + 1,
            "panoId": pid,
            "cluster": cid,
            "shot": shot.key,
            "rotDiffDeg": round(angle_deg(ours.world_to_cam, sfm.world_to_cam), 2),
            "posDiffM": round(float(np.linalg.norm(ours.position[:2] - sfm.position[:2])), 2),
            "points": int(near.sum()),
            "colourSfm": round(c_sfm, 1),
            "colourOurs": round(c_ours, 1),
            "colourShuffled": round(c_shuffled, 1),
            "depthRatio": round(float(np.exp(np.median(log_r))), 3),
            "ratioSpread": round(float(np.percentile(log_r, 75) - np.percentile(log_r, 25)), 3),
            "within15": round(float((np.abs(log_r) < np.log(1.15)).mean()), 3),
            "cameraHeightM": round(height, 2),
        }
        rows.append(r)
        print(" ".join(f"{k} {v}" for k, v in r.items() if k not in ("panoId", "cluster", "shot")))
        if i in OVERLAYS:
            img = cv2.cvtColor(photo, cv2.COLOR_RGB2BGR)
            hue = np.clip((np.log(dist[near] / np.maximum(depth[row[near], col[near]], 0.1)) + 0.5) * 180, 0, 179)
            for y, x, hh in zip(row[near], col[near], hue):
                bgr = cv2.cvtColor(np.uint8([[[hh, 255, 255]]]), cv2.COLOR_HSV2BGR)[0, 0]
                cv2.circle(img, (int(x), int(y)), 2, tuple(int(c) for c in bgr), -1)
            out = cache / "overlays" / f"stop{i + 1:02d}.jpg"
            out.parent.mkdir(parents=True, exist_ok=True)
            cv2.imwrite(str(out), img)

    ok = [r for r in rows if r.get("shot")]

    def med(k: str) -> float:
        return round(float(np.nanmedian([r[k] for r in ok])), 3)

    summary = {k: med(k) for k in ("rotDiffDeg", "posDiffM", "points", "colourSfm", "colourOurs", "colourShuffled", "depthRatio", "ratioSpread", "within15", "cameraHeightM")}
    print(f"{len(ok)}/{len(rows)} stops matched; medians: " + "  ".join(f"{k} {v}" for k, v in summary.items()))
    (cache / "spike.json").write_text(json.dumps({"summary": summary, "stops": rows}, indent=1))


if __name__ == "__main__":
    main()
