"""Stage 5b review sheet: the hosted looks (all ten presets since 12-01) on a few demo stops, plus a CLIP check that
each look really is what its name says: for Cyberpunk and Rainy night not just a colour
tint over the photo, for Snow a realistic photo rather than a painting.

    python -m backend.eval.looks_sheet                     # stops 2 5 8, stored looks only
    python -m backend.eval.looks_sheet --make              # make missing looks via the backend
    python -m backend.eval.looks_sheet --stops 8 --no-clip
    python -m backend.eval.looks_sheet --presets watercolour pixel-art --make

Looks are the ones the app shows (hosted, default seed), found in data/panos/<id>/looks/.
--make asks the running backend (POST /looks, ~115 Neurons each) for any that are missing.

CLIP (openai/clip-vit-base-patch32, ~600 MB on first use) sees four level views of each pano
and picks between two captions per check: what the look should be, and the failure
the owner reported (e.g. "a normal street with pink and purple lights" for Cyberpunk, "a
digital painting" for Snow, which wasn't realistic enough). A look passes a check when CLIP
prefers its caption (p > 0.5) and, for checks about what changed, more than for the photo.
Writes data/eval/looks_sheet.jpg and appends to data/eval/looks_clip.jsonl.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from typing import Any

import cv2
import numpy as np

import backend.api.config  # noqa: F401 - loads .env
from backend.api import mapillary
from backend.api.config import load_settings
from backend.api.depth_service import decode_equirect
from backend.pipeline.equirect import View, equirect_to_view
from backend.pipeline.stylize import PRESETS, LookParams, default_scope
from backend.scripts.precompute_depth import demo_route_ids

CLIP_MODEL = "openai/clip-vit-base-patch32"
# Checks per preset: (what the look should be, what it must not be, compare with the photo).
# With "compare", the look must also beat the photo on it (it changed the scene that way).
CHECKS: dict[str, list[tuple[str, str, bool]]] = {
    # Snow's complaint was realism: it must look like a photo, not a painting, and be snowier
    # than the photo. ("a sunny street with white paint on the ground" was tried first, 11-30:
    # CLIP can't tell white paint from snow cover, so it judged nothing.)
    "snow": [
        ("a photo of a snowy city street on an overcast winter day", "a digital painting of a snowy city street", False),
        ("a city street covered in snow", "a city street without snow", True),
    ],
    "rainy-night": [
        (
            "a photo of a city street at night in the rain with glowing street lights",
            "a photo of a city street in daylight with a dark blue filter",
            True,
        ),
    ],
    "cyberpunk": [
        (
            "a cyberpunk city street at night with glowing neon signs",
            "a normal city street in daylight with pink and purple lights",
            True,
        ),
    ],
    # Back on 12-01. Light and season presets must stay photos; painterly ones must read as
    # the medium rather than a photo (the test branch's complaint about the old styles). With
    # "a photo with a painterly filter" as the alternative CLIP failed clear paintings
    # (0.20, 0.19 at stop 8): it can't tell that wording apart from a painting.
    "sunlight": [
        ("a photo of a city street on a sunny day with clear blue sky and sharp shadows", "a photo of a city street on an overcast grey day", False),
    ],
    "autumn": [
        ("a photo of a city street in autumn with orange and yellow leaves", "a photo of a city street in summer with green trees", True),
    ],
    "film-noir": [
        ("a black and white film noir photo of a city street at night", "a black and white photo of a city street in daylight", True),
    ],
    "watercolour": [
        ("a watercolour painting of a city street", "a photo of a city street with a soft filter", True),
    ],
    "oil-painting": [
        ("an oil painting of a city street", "a photo of a city street", True),
    ],
    "ukiyo-e": [
        ("a woodblock print illustration of a city street", "a photo of a city street", True),
    ],
    "pixel-art": [
        ("pixel art of a city street from a retro video game", "a blurry photo of a city street", True),
    ],
}
SHEET_W, SHEET_H = 768, 384


def app_params(preset: str) -> dict[str, Any]:
    """The params the app asks for (frontend looks/params.ts lookParams), normalised."""
    return LookParams.from_dict(
        {"preset": preset, "scope": default_scope(preset, ""), "engine": "hosted"}
    ).to_dict()


def stored_look(settings, pano_id: str, preset: str) -> np.ndarray | None:  # noqa: ANN001
    index = settings.data_dir / "panos" / pano_id / "looks" / "index.json"
    try:
        looks = json.loads(index.read_text()).get("looks", [])
    except (OSError, json.JSONDecodeError):
        return None
    want = app_params(preset)
    for info in looks:
        if info.get("params") == want:
            bgr = cv2.imread(str(index.parent / f"{info['key']}.jpg"))
            if bgr is not None:
                return cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
    return None


def make_look(backend: str, pano_id: str, image: bytes, preset: str) -> None:
    import httpx

    c = httpx.Client(base_url=backend, timeout=60)
    r = c.post(
        "/looks",
        data={"panoId": pano_id, "params": json.dumps(app_params(preset))},
        files={"image": ("e.jpg", image, "image/jpeg")},
    )
    if r.status_code >= 400:
        raise RuntimeError(f"{preset} {pano_id}: {r.status_code} {r.text[:200]}")
    job = r.json().get("job")
    while job and job["status"] in ("queued", "running"):
        time.sleep(1)
        job = c.get(f"/jobs/{job['id']}").json()
    if job and job["status"] != "done":
        raise RuntimeError(f"{preset} {pano_id}: {job['status']} {job.get('error')}")


class ClipJudge:
    def __init__(self) -> None:
        import torch
        from transformers import CLIPModel, CLIPProcessor

        self.torch = torch
        self.model = CLIPModel.from_pretrained(CLIP_MODEL).eval()
        self.proc = CLIPProcessor.from_pretrained(CLIP_MODEL)

    def p_first(self, rgb: np.ndarray, captions: tuple[str, str]) -> float:
        """P(first caption) for four level views (front, right, back, left), averaged."""
        views = [equirect_to_view(rgb, View(yaw, 0, 90, 224)) for yaw in (0, 90, 180, 270)]
        with self.torch.inference_mode():
            inp = self.proc(text=list(captions), images=views, return_tensors="pt", padding=True)
            logits = self.model(**inp).logits_per_image  # (views, 2)
            p = logits.softmax(dim=-1)[:, 0].mean().item()
        return float(p)


def label(img: np.ndarray, text: str) -> np.ndarray:
    out = img.copy()
    cv2.rectangle(out, (0, 0), (len(text) * 9 + 12, 24), (0, 0, 0), -1)
    cv2.putText(out, text, (6, 17), cv2.FONT_HERSHEY_SIMPLEX, 0.48, (255, 255, 255), 1, cv2.LINE_AA)
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--stops", type=int, nargs="+", default=[2, 5, 8], help="demo route indices")
    ap.add_argument("--make", action="store_true", help="make missing looks via the backend")
    ap.add_argument("--backend", default="http://localhost:8000")
    ap.add_argument("--no-clip", action="store_true")
    ap.add_argument("--presets", nargs="+", choices=sorted(PRESETS), default=list(PRESETS), help="default: all")
    a = ap.parse_args(argv)
    settings = load_settings()
    ids = demo_route_ids()
    judge = None if a.no_clip else ClipJudge()
    rows, results = [], []
    for i in a.stops:
        pid = ids[i]
        stored = settings.data_dir / "panos" / pid / "equirect.jpg"
        image = stored.read_bytes() if stored.exists() else mapillary.image_bytes(pid)
        photo = decode_equirect(image)
        cells = [label(cv2.resize(photo, (SHEET_W, SHEET_H), interpolation=cv2.INTER_AREA), f"stop {i}: photo")]
        for preset in a.presets:
            look = stored_look(settings, pid, preset)
            if look is None and a.make:
                make_look(a.backend, pid, image, preset)
                look = stored_look(settings, pid, preset)
            if look is None:
                cells.append(label(np.zeros((SHEET_H, SHEET_W, 3), np.uint8), f"{preset}: not made"))
                continue
            text = PRESETS[preset].label
            if judge is not None:
                checks = []
                for pos, neg, compare in CHECKS[preset]:
                    p_look = judge.p_first(look, (pos, neg))
                    p_photo = judge.p_first(photo, (pos, neg))
                    ok = p_look > 0.5 and (not compare or p_look > p_photo)
                    checks.append({"caption": pos, "pLook": round(p_look, 3), "pPhoto": round(p_photo, 3), "pass": ok})
                ok = all(c["pass"] for c in checks)
                results.append({"stop": i, "panoId": pid, "preset": preset, "checks": checks, "pass": ok})
                text += "  CLIP " + " / ".join(f"{c['pLook']:.2f}" for c in checks) + (" PASS" if ok else " FAIL")
            cells.append(label(cv2.resize(look, (SHEET_W, SHEET_H), interpolation=cv2.INTER_AREA), text))
        rows.append(np.concatenate(cells, axis=1))
    width = max(r.shape[1] for r in rows)
    rows = [np.pad(r, ((0, 0), (0, width - r.shape[1]), (0, 0))) for r in rows]
    out = settings.data_dir / "eval" / "looks_sheet.jpg"
    out.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(out), cv2.cvtColor(np.concatenate(rows, axis=0), cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 88])
    if results:
        with (settings.data_dir / "eval" / "looks_clip.jsonl").open("a") as f:
            f.write(json.dumps({"at": time.time(), "results": results}) + "\n")
        print(f"{'stop':>4}  {'preset':<12} {'look':>5} {'photo':>5}  check")
        for r in results:
            for c in r["checks"]:
                mark = "pass" if c["pass"] else "FAIL"
                print(f"{r['stop']:>4}  {r['preset']:<12} {c['pLook']:>5.2f} {c['pPhoto']:>5.2f}  {mark}  {c['caption']}")
        print(f"{sum(r['pass'] for r in results)}/{len(results)} pass")
    print(out)
    return 0 if all(r["pass"] for r in results) else 1


if __name__ == "__main__":
    sys.exit(main())
