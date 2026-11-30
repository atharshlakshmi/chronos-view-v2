"""Stage 5b spike: hosted looks on a few demo stops, side by side, with time and Neurons.

    python -m backend.scripts.spike_hosted_looks                       # stops 3 8 14, all presets, klein-4b
    python -m backend.scripts.spike_hosted_looks --models klein-4b klein-9b --stops 3
    python -m backend.scripts.spike_hosted_looks --no-seam --presets cyberpunk

Needs CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN (and VITE_MAPILLARY_TOKEN when the
photo isn't stored) in .env. Writes data/eval/spike_5b/<preset>.jpg (rows = stops; columns =
photo, the old local look if one exists, then each model) and appends runs to
data/eval/spike_5b/runs.jsonl. Spending is counted in data/eval/quota.json.
"""

from __future__ import annotations

import argparse
import json
import sys
import time

import cv2
import numpy as np

from backend.api import mapillary
from backend.api.config import load_settings
from backend.api.depth_service import decode_equirect
from backend.pipeline.hosted import (
    MODELS,
    PROMPTS,
    CloudflareEditor,
    HostedError,
    QuotaLedger,
    hosted_look,
)
from backend.scripts.precompute_depth import demo_route_ids

OLD_PRESET = {"snow": "snow", "rainy-night": "rainy-night", "cyberpunk": "cyberpunk"}


def photo(settings, pano_id: str) -> np.ndarray:  # noqa: ANN001
    stored = settings.data_dir / "panos" / pano_id / "equirect.jpg"
    data = stored.read_bytes() if stored.exists() else mapillary.image_bytes(pano_id)
    return decode_equirect(data)


def old_look(settings, pano_id: str, preset: str) -> np.ndarray | None:  # noqa: ANN001
    index = settings.data_dir / "panos" / pano_id / "looks" / "index.json"
    try:
        looks = json.loads(index.read_text()).get("looks", [])
    except (OSError, json.JSONDecodeError):
        return None
    for info in looks:
        if info.get("params", {}).get("preset") == preset:
            bgr = cv2.imread(str(index.parent / f"{info['key']}.jpg"))
            if bgr is not None:
                return cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
    return None


def label(img: np.ndarray, text: str) -> np.ndarray:
    out = img.copy()
    cv2.rectangle(out, (0, 0), (len(text) * 11 + 12, 26), (0, 0, 0), -1)
    cv2.putText(out, text, (6, 19), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (255, 255, 255), 1, cv2.LINE_AA)
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--stops", type=int, nargs="+", default=[3, 8, 14], help="demo route indices")
    ap.add_argument("--presets", nargs="+", default=list(PROMPTS), choices=list(PROMPTS))
    ap.add_argument("--models", nargs="+", default=["klein-4b"], choices=list(MODELS))
    ap.add_argument("--size", default="1024x512")
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--no-seam", action="store_true")
    a = ap.parse_args(argv)
    settings = load_settings()
    w, h = (int(v) for v in a.size.split("x"))
    out_dir = settings.data_dir / "eval" / "spike_5b"
    out_dir.mkdir(parents=True, exist_ok=True)
    ledger = QuotaLedger(settings.data_dir / "eval" / "quota.json")
    try:
        editors = {m: CloudflareEditor.from_env(m, ledger) for m in a.models}
    except HostedError as err:
        print(err, file=sys.stderr)
        return 1
    ids = demo_route_ids()
    stops = [(i, ids[i]) for i in a.stops]
    photos = {pid: photo(settings, pid) for _, pid in stops}
    print(f"Neurons spent today before the run: {ledger.spent():.0f}")
    for preset in a.presets:
        rows = []
        for i, pid in stops:
            cells = [label(cv2.resize(photos[pid], (w, h), interpolation=cv2.INTER_AREA), f"stop {i}: photo")]
            old = old_look(settings, pid, OLD_PRESET[preset])
            if old is not None:
                cells.append(label(cv2.resize(old, (w, h)), "old local look"))
            for m, ed in editors.items():
                t0 = time.perf_counter()
                try:
                    res = hosted_look(photos[pid], PROMPTS[preset], ed, out_size=(w, h), seed=a.seed, seam=not a.no_seam)
                except HostedError as err:
                    print(f"  {preset} stop {i} {m}: {err}", file=sys.stderr)
                    cells.append(label(np.zeros((h, w, 3), np.uint8), f"{m}: failed"))
                    continue
                secs = time.perf_counter() - t0
                cv2.imwrite(str(out_dir / f"{preset}-{i}-{m}.jpg"), cv2.cvtColor(res.rgb, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 92])
                cells.append(label(res.rgb, f"{m} {secs:.1f}s {res.stats['neurons']:.0f}N seam {res.stats['seamDiff']}/{res.stats['adjacentDiff']}"))
                with (out_dir / "runs.jsonl").open("a") as f:
                    f.write(json.dumps({"preset": preset, "stop": i, "panoId": pid, "seconds": round(secs, 2), **res.stats}) + "\n")
                print(f"  {preset} stop {i} {m}: {secs:.1f} s, {res.stats['neurons']:.0f} Neurons, seam {res.stats['seamDiff']} vs {res.stats['adjacentDiff']}")
            rows.append(np.concatenate(cells, axis=1))
        width = max(r.shape[1] for r in rows)
        rows = [np.pad(r, ((0, 0), (0, width - r.shape[1]), (0, 0))) for r in rows]
        sheet = out_dir / f"{preset}.jpg"
        cv2.imwrite(str(sheet), cv2.cvtColor(np.concatenate(rows, axis=0), cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 88])
        print(f"{preset}: {sheet}")
    print(f"Neurons spent today: {ledger.spent():.0f} / {ledger.daily}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
