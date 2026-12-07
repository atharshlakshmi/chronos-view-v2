"""How well the rider is hidden (Stage 4b C8): rebuild the street under the rider for panos
with depth and score it.

    python -m backend.eval.nadir_check --demo-route            # the 10 demo stops
    python -m backend.eval.nadir_check --stored --limit 20     # panos with depth, off the route too
    python -m backend.eval.nadir_check 1495706038133348 --segment
    python -m backend.eval.nadir_check --demo-route --save     # also store them for the app
    python -m backend.eval.nadir_check --demo-route --telea    # OpenCV's fill instead of LaMa (before 4c)

For each pano, its neighbours are the panos of the **same sequence** within 12 m that have
depth (as the app sends them). Writes data/eval/nadir/<id>.jpg (looking straight down:
photo | patch | what was replaced) and appends a line per pano to data/eval/nadir.jsonl:

- `riderLeft`: share of the down view the rig detector still finds after cleaning (SegFormer,
  with --segment; ~0 is the goal; the photo's own share is `riderBefore`);
- `seam`: mean colour step across the patch's border vs the photo's own steps nearby (1 = no
  visible edge);
- the patch's own stats (neighbours used, share inpainted, camera height) and the quality
  gate's verdict (`rejected`, nadir.check_patch).

Graph metadata and 2048 px images are cached under data/eval/nadir/cache (needs the token
in .env the first time). No look quota is used.
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from dotenv import load_dotenv

from backend.api import mapillary
from backend.api.depth_service import decode_equirect
from backend.pipeline import nadir
from backend.pipeline.consistency import stop_pose
from backend.pipeline.depth import load_depth_png
from backend.pipeline.equirect import View, equirect_to_view
from backend.pipeline.rig import DOWN_VIEW, rig_mask_from_probability

DATA = Path("data")
OUT = DATA / "eval" / "nadir"
CACHE = OUT / "cache"
LOG = DATA / "eval" / "nadir.jsonl"
SHOW = View(0.0, -90.0, 120.0, 384)


def meta(pano_id: str) -> dict[str, Any]:
    path = CACHE / f"{pano_id}.json"
    if path.exists():
        return json.loads(path.read_text())
    m = mapillary.stop_from_meta(mapillary.image_meta(pano_id))
    m["sequence"] = m.get("sequence") or ""
    CACHE.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(m))
    return m


def image(pano_id: str) -> np.ndarray:
    path = CACHE / f"{pano_id}.jpg"
    if not path.exists():
        path.write_bytes(mapillary.image_bytes(pano_id))
    return decode_equirect(path.read_bytes())


def depth(pano_id: str) -> np.ndarray | None:
    p = DATA / "panos" / pano_id / "depth.png"
    return load_depth_png(p) if p.exists() else None


def rig(pano_id: str) -> np.ndarray | None:
    p = DATA / "panos" / pano_id / "rig.png"
    m = cv2.imread(str(p), cv2.IMREAD_GRAYSCALE) if p.exists() else None
    return None if m is None else m > 127


def with_depth() -> list[str]:
    return sorted(p.parent.name for p in (DATA / "panos").glob("*/depth.png"))


def neighbours_of(pano_id: str, pool: list[str]) -> list[str]:
    me = meta(pano_id)
    out = []
    for other in pool:
        if other == pano_id:
            continue
        m = meta(other)
        if m.get("sequence") != me.get("sequence"):
            continue
        d = float(np.linalg.norm(stop_pose((me["lat"], me["lng"]), m["lat"], m["lng"], 0, None).position))
        if d <= nadir.MAX_SOURCE_M:
            out.append((d, other))
    return [o for _, o in sorted(out)][:3]


def run(ids: list[str], segment: bool, pool: list[str], save: bool = False, telea: bool = False) -> None:
    seg = None
    inpaint = None
    if segment:
        import torch

        from backend.pipeline.depth import HfSkySegmenter

        dev = torch.device("mps" if torch.backends.mps.is_available() else "cuda" if torch.cuda.is_available() else "cpu")
        seg = HfSkySegmenter("nvidia/segformer-b2-finetuned-ade-512-512", dev)
    if not telea:
        import torch

        from backend.pipeline import lama

        inpaint = lama.load(torch.device("mps" if torch.backends.mps.is_available() else "cuda" if torch.cuda.is_available() else "cpu"))
    OUT.mkdir(parents=True, exist_ok=True)
    rows = []
    for pano_id in ids:
        d = depth(pano_id)
        if d is None:
            print(pano_id, "no depth")
            continue
        me = meta(pano_id)
        origin = (me["lat"], me["lng"])
        near_ids = neighbours_of(pano_id, pool)
        near = []
        for n in near_ids:
            nd = depth(n)
            m = meta(n)
            if nd is not None:
                pose = stop_pose(origin, m["lat"], m["lng"], m["heading"], m["rotation"])
                near.append(nadir.Neighbour(image(n), nd, pose, rig(n)))
        photo = image(pano_id)
        pose = stop_pose(origin, me["lat"], me["lng"], me["heading"], me["rotation"])
        t0 = time.perf_counter()
        patch, stats = nadir.clean_nadir(photo, d, pose, rig(pano_id), near, inpaint)
        secs = time.perf_counter() - t0
        small = cv2.resize(photo, (nadir.WIDTH, nadir.HEIGHT), interpolation=cv2.INTER_AREA)
        patched = small if stats.get("rejected") else nadir.apply_patch(small, patch)
        hole = np.zeros(small.shape[:2], bool)
        hole[nadir.band_rows(nadir.HEIGHT) :] = patch[..., 3] > 127
        row: dict[str, Any] = {
            "panoId": pano_id,
            "sources": near_ids,
            "seam": nadir.seam_score(small.astype(np.float32), nadir.apply_patch(small, patch).astype(np.float32), hole),
            "seconds": round(secs, 2),
            **{k: v for k, v in stats.items() if k not in ("v0", "width", "version")},
        }
        if seg is not None:
            before = rig_mask_from_probability(seg.rig_probability([equirect_to_view(small, DOWN_VIEW)])[0])
            after = rig_mask_from_probability(seg.rig_probability([equirect_to_view(patched, DOWN_VIEW)])[0])
            row["riderBefore"] = round(float((before > 0.5).mean()), 4)
            row["riderLeft"] = round(float((after > 0.5).mean()), 4)
        diff = np.abs(patched.astype(np.int16) - small.astype(np.int16)).sum(-1) > 12
        changed = np.where(diff[..., None], patched, (small * 0.35).astype(np.uint8))
        sheet = np.hstack([equirect_to_view(x, SHOW) for x in (small, nadir.apply_patch(small, patch), changed)])
        cv2.imwrite(str(OUT / f"{pano_id}.jpg"), cv2.cvtColor(sheet, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 85])
        rows.append(row)
        print(json.dumps(row))
        if save:
            nadir.save(DATA / "panos" / pano_id, patch, {
                **stats, "panoId": pano_id, "sources": near_ids, "seconds": round(secs, 2), "createdAt": time.time(),
                "url": None if stats.get("rejected") else f"/panos/{pano_id}/nadir.png",
                # Licensing: the patch is made from these CC-BY-SA photos.
                "derivedFrom": [f"data/panos/{p} (see meta.json for attribution)" for p in [pano_id, *near_ids]],
            })
    with LOG.open("a") as f:
        for r in rows:
            f.write(json.dumps({"at": time.time(), "version": nadir.NADIR_VERSION, **r}) + "\n")
    if rows:
        keys = ["seam", "inpainted"] + (["riderBefore", "riderLeft"] if seg else [])
        print("mean", {k: round(float(np.mean([r.get(k, 0) for r in rows])), 4) for k in keys},
              "rejected", sum(bool(r.get("rejected")) for r in rows), "of", len(rows))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("ids", nargs="*")
    ap.add_argument("--demo-route", action="store_true")
    ap.add_argument("--stored", action="store_true", help="every pano with depth")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--file", type=Path, help="pano IDs, one per line")
    ap.add_argument("--segment", action="store_true", help="score riderLeft with SegFormer")
    ap.add_argument("--save", action="store_true", help="store nadir.png/json for the app (as POST /nadir)")
    ap.add_argument("--telea", action="store_true", help="fill with OpenCV's Telea instead of LaMa")
    a = ap.parse_args()
    load_dotenv()
    pool = with_depth()
    ids = list(a.ids) + (a.file.read_text().split() if a.file else [])
    if a.demo_route:
        ids += [s["panoId"] for s in json.loads((DATA / "routes" / "demo.json").read_text())["stops"]]
    if a.stored:
        ids += pool
    ids = list(dict.fromkeys(ids))
    if a.limit:
        ids = ids[: a.limit]
    run(ids, a.segment, pool, a.save, a.telea)


if __name__ == "__main__":
    main()
