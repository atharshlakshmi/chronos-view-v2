"""Hosted looks (Stage 5b): an image-edit model behind a free API makes the look.

Cloudflare Workers AI runs FLUX.2 [klein] (4 fixed steps). It edits from an instruction and
takes up to 4 reference images (`input_image_0..3`, each smaller than 512×512) as multipart
form data, and answers with a base64 image. Free tier: 10,000 Neurons a day (reset 00:00
UTC); klein-4b costs ~5.4 Neurons per input 512² tile and ~26 per output 512² tile, so a
1024×512 look with its seam pass is ~125 Neurons.

The model doesn't know the picture wraps around, so the left and right edges come out
unrelated. A second call on the pano rolled by half its width puts that seam in the middle
of the frame; near the edges the result takes the rolled call instead (cosine blend).
"""

from __future__ import annotations

import base64
import json
import math
import os
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Protocol

import cv2
import numpy as np

CF_API = "https://api.cloudflare.com/client/v4/accounts/{account}/ai/run/{model}"
MODELS = {
    "klein-4b": "@cf/black-forest-labs/flux-2-klein-4b",
    "klein-9b": "@cf/black-forest-labs/flux-2-klein-9b",
}
DEFAULT_MODEL = "klein-4b"
DAILY_NEURONS = 10_000
# Inputs must be smaller than 512×512; outputs 256–1920 per side.
MAX_INPUT = 496
OUT_MIN, OUT_MAX = 256, 1920


class HostedError(RuntimeError):
    pass


class MissingCredentials(HostedError):
    pass


class QuotaExceeded(HostedError):
    pass


class Cancelled(Exception):
    pass


class EditModel(Protocol):
    """One image edit; injectable for tests."""

    model_id: str

    def edit(
        self, prompt: str, images: list[np.ndarray], width: int, height: int, seed: int,
        guidance: float | None = None,
    ) -> np.ndarray: ...


def neurons_for(model: str, inputs: list[tuple[int, int]], width: int, height: int) -> float:
    """Neuron cost of one call (Workers AI pricing, 2026-11)."""
    tiles = lambda w, h: math.ceil(w / 512) * math.ceil(h / 512)  # noqa: E731
    if model.endswith("klein-9b"):
        mp = width * height / 1024**2
        return 1363.64 + 181.82 * max(0.0, mp - 1) + sum(181.82 * w * h / 1024**2 for w, h in inputs)
    return 26.05 * tiles(width, height) + sum(5.37 * tiles(w, h) for w, h in inputs)


class QuotaLedger:
    """Neurons spent today (UTC), kept in a small JSON file so scripts and the server share it."""

    def __init__(self, path: Path, daily: float = DAILY_NEURONS) -> None:
        self.path, self.daily = path, daily

    @staticmethod
    def _today() -> str:
        return datetime.now(UTC).strftime("%Y-%m-%d")

    def spent(self) -> float:
        try:
            d = json.loads(self.path.read_text())
        except (OSError, json.JSONDecodeError):
            return 0.0
        return float(d.get("neurons", 0)) if d.get("day") == self._today() else 0.0

    def check(self, cost: float) -> None:
        if self.spent() + cost > self.daily:
            raise QuotaExceeded("Today's free looks are used up (more after 00:00 UTC); stored looks still show")

    def add(self, cost: float) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"day": self._today(), "neurons": round(self.spent() + cost, 2)}))
        tmp.replace(self.path)


def _png(rgb: np.ndarray) -> bytes:
    ok, buf = cv2.imencode(".png", cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))
    if not ok:
        raise HostedError("Could not encode the input image")
    return buf.tobytes()


def _decode(data: bytes) -> np.ndarray:
    bgr = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if bgr is None:
        raise HostedError("The model returned an image we can't read")
    return cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)


class CloudflareEditor:
    """FLUX.2 [klein] on Workers AI over REST. Retries 429/5xx with backoff; a 429 that
    says the daily allocation is used up becomes QuotaExceeded."""

    def __init__(
        self,
        account: str,
        token: str,
        model: str = DEFAULT_MODEL,
        ledger: QuotaLedger | None = None,
        timeout: float = 120,
        retries: int = 3,
        client: Any = None,
    ) -> None:
        if not account or not token:
            raise MissingCredentials(
                "Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in .env to make new looks"
            )
        import httpx

        self.model = MODELS.get(model, model)
        self.model_id = f"cloudflare:{self.model}"
        self.url = CF_API.format(account=account, model=self.model)
        self.ledger = ledger
        self.retries = retries
        self.client = client or httpx.Client(
            timeout=timeout, headers={"Authorization": f"Bearer {token}"}
        )
        self.last_neurons = 0.0

    @staticmethod
    def from_env(model: str | None = None, ledger: QuotaLedger | None = None) -> CloudflareEditor:
        return CloudflareEditor(
            os.getenv("CLOUDFLARE_ACCOUNT_ID", ""),
            os.getenv("CLOUDFLARE_API_TOKEN", ""),
            model or os.getenv("CHRONOS_LOOKS_MODEL") or DEFAULT_MODEL,
            ledger,
        )

    def edit(
        self, prompt: str, images: list[np.ndarray], width: int, height: int, seed: int,
        guidance: float | None = None,
    ) -> np.ndarray:
        if len(images) > 4:
            raise HostedError("At most 4 reference images")
        for im in images:
            if max(im.shape[:2]) >= 512:
                raise HostedError("Reference images must be smaller than 512×512")
        width = int(np.clip(width, OUT_MIN, OUT_MAX)) // 16 * 16
        height = int(np.clip(height, OUT_MIN, OUT_MAX)) // 16 * 16
        cost = neurons_for(self.model, [(i.shape[1], i.shape[0]) for i in images], width, height)
        if self.ledger is not None:
            self.ledger.check(cost)
        data = {"prompt": prompt, "width": str(width), "height": str(height), "seed": str(seed)}
        if guidance is not None:
            data["guidance"] = str(guidance)
        files = {f"input_image_{i}": (f"{i}.png", _png(im), "image/png") for i, im in enumerate(images)}
        delay = 2.0
        for attempt in range(self.retries + 1):
            res = self.client.post(self.url, data=data, files=files or None)
            if res.status_code == 200:
                break
            text = res.text[:400]
            if res.status_code == 429 and ("daily" in text.lower() or "neuron" in text.lower()):
                if self.ledger is not None:
                    # Our estimate undercounts (11-30); Cloudflare's word is final for today.
                    self.ledger.add(max(0.0, self.ledger.daily - self.ledger.spent()))
                raise QuotaExceeded("Today's free looks are used up (more after 00:00 UTC); stored looks still show")
            if res.status_code in (401, 403):
                raise MissingCredentials(f"Cloudflare refused the token ({res.status_code})")
            if res.status_code not in (429, 500, 502, 503, 504) or attempt == self.retries:
                raise HostedError(f"Workers AI {res.status_code}: {text}")
            time.sleep(delay)
            delay *= 2
        body = res.json()
        result = body.get("result", body) if isinstance(body, dict) else {}
        image = result.get("image") if isinstance(result, dict) else None
        if not image:
            raise HostedError(f"No image in the reply: {str(body)[:200]}")
        if self.ledger is not None:
            self.ledger.add(cost)
        self.last_neurons = cost
        out = _decode(base64.b64decode(image))
        if out.shape[:2] != (height, width):
            out = cv2.resize(out, (width, height), interpolation=cv2.INTER_CUBIC)
        return out


def input_size(width: int, height: int, limit: int = MAX_INPUT) -> tuple[int, int]:
    """Largest size inside the model's input limit (multiples of 16) with the same aspect as
    the image, exactly where possible: the model fits its picture to the output's aspect, so
    496×240 for a 2:1 pano (2.07:1) came back squashed ~4% and shifted ~5% of the height
    (12-01). A 2:1 pano gets 480×240."""
    k = min(1.0, limit / max(width, height))
    best = (max(16, int(width * k) // 16 * 16), max(16, int(height * k) // 16 * 16))
    aspect = width / height
    for iw in range(best[0], 15, -16):
        ih = round(iw / aspect / 16) * 16
        if ih >= 16 and abs(iw / ih - aspect) <= 0.005 * aspect:
            return iw, ih
    return best


def seam_weight(width: int, band: float = 0.18) -> np.ndarray:
    """(W,) weight of the rolled call: 1 at the left/right edges, 0 beyond `band` of the
    width from them, cosine in between."""
    x = (np.arange(width) + 0.5) / width
    edge = np.minimum(x, 1 - x) / band  # 0 at the edges, 1 at band
    t = np.clip(edge, 0, 1)
    return (0.5 + 0.5 * np.cos(np.pi * t)).astype(np.float32)


@dataclass
class HostedResult:
    rgb: np.ndarray
    stats: dict[str, Any]


Progress = Callable[[float, str], None]


def hosted_look(
    rgb: np.ndarray,
    prompt: str,
    editor: EditModel,
    *,
    out_size: tuple[int, int] = (1024, 512),
    seed: int = 7,
    guidance: float | None = None,
    refs: list[np.ndarray] | None = None,
    seam: bool = True,
    progress: Progress = lambda f, m: None,
    cancelled: Callable[[], bool] = lambda: False,
) -> HostedResult:
    """The look for an equirect `rgb`. `refs` are extra reference images (already under the
    input limit), e.g. a neighbour's warped look or a style image."""
    w, h = out_size
    iw, ih = input_size(rgb.shape[1], rgb.shape[0])
    small = cv2.resize(rgb, (iw, ih), interpolation=cv2.INTER_AREA)
    refs = refs or []
    t0 = time.perf_counter()
    neurons = 0.0
    progress(0.05, "generating")
    a = editor.edit(prompt, [small, *refs], w, h, seed, guidance)
    neurons += getattr(editor, "last_neurons", 0.0)
    out = a
    if seam:
        if cancelled():
            raise Cancelled()
        progress(0.5, "joining the seam")
        rolled_refs = [np.roll(r, r.shape[1] // 2, axis=1) for r in refs]
        b = editor.edit(prompt, [np.roll(small, iw // 2, axis=1), *rolled_refs], w, h, seed, guidance)
        neurons += getattr(editor, "last_neurons", 0.0)
        b = np.roll(b, -(w // 2), axis=1)
        wb = seam_weight(w)[None, :, None]
        out = (a.astype(np.float32) * (1 - wb) + b.astype(np.float32) * wb).round().astype(np.uint8)
    if cancelled():
        raise Cancelled()
    progress(1.0, "done")
    seam_d = float(np.abs(out[:, 0].astype(np.int16) - out[:, -1].astype(np.int16)).mean())
    inner = float(np.abs(out[:, 0].astype(np.int16) - out[:, 1].astype(np.int16)).mean())
    return HostedResult(
        out,
        {
            "width": w,
            "height": h,
            "inputSize": [iw, ih],
            "prompt": prompt,
            "model": editor.model_id,
            "seamPass": seam,
            "references": len(refs),
            "neurons": round(neurons, 1),
            "apiSeconds": round(time.perf_counter() - t0, 2),
            "seamDiff": round(seam_d, 2),
            "adjacentDiff": round(inner, 2),
        },
    )


# Instruction prompts for the three presets (Stage 5b, fixes from PLAN 1b). Changing a prompt
# changes the looks: bump HOSTED_VERSION (part of the cache key).
# v3 (12-01): the viewer adds falling snow and rain, fog and glow, so the prompts leave those
# out (baked in at 496 px they smear and double up). The model makes all settled snow itself
# (the owner turned down a viewer snow layer): Snow asks for trampled, uneven snow with
# ruts, slush, footprints and banks, not a plain white sheet. Night looks ask for crisp,
# bright, saturated lights for the glow. Phrased positively: "no falling snow" tends to add it.
# v4 (12-01): Snow is finished on the photo itself (pipeline/snow.py, LooksService.finish_on_photo).
# v5 (12-01): exact 2:1 input (480×240; no more squashed looks); Snow without footprints
# (they came out giant near the camera).
# 12-01: the seven presets cut in 5b came back, plus a typed prompt (`prompt_for`). Adding a
# prompt changes no existing look, so the version stays; edit one of these → bump it.
# Painterly prompts (from the teammate's `test` branch) ask for real strokes, washes or flat
# colour and say "not a photograph": milder wording came back as a filtered photo.
HOSTED_VERSION = "hosted-v5"
# Output size of a hosted look (2 tiles: ~115 Neurons with the seam pass, ~85 looks a day).
HOSTED_SIZE = (1024, 512)
KEEP = (
    "Keep every building, window, sign, the street layout and the camera view exactly the same."
)
PROMPTS: dict[str, str] = {
    "snow": (
        "Turn this street photo into an overcast winter day after a heavy snowfall. Deep, "
        "uneven snow covers the street and pavements, trampled in places, with thin darker "
        "grey tyre tracks and snowbanks piled along the kerbs and against the walls. White snow caps the roofs, ledges, window sills, the tops of "
        "parked cars, lamp posts and tree branches. Walls and building fronts keep their own "
        "colours and textures. Flat grey overcast sky, soft diffuse light, no sunlight and no "
        "hard shadows, calm clear air, people in winter coats. Do not add anything new: keep "
        "the market stalls, tents, monuments, vehicles, people and open spaces where they "
        "are, and only trees that are already there lose their leaves. "
        f"{KEEP} Sharp, photorealistic winter photograph."
    ),
    "rainy-night": (
        "Turn this street photo into a night just after rain. Dark night sky, no daylight. "
        "Street lamps and shop windows shine with bright, warm light, many windows lit, the "
        "building fronts dark between them. Wet glossy pavement with puddles reflecting the "
        "lights, people with umbrellas. Calm clear air, crisp lights. "
        f"{KEEP} Sharp, photorealistic."
    ),
    "cyberpunk": (
        "Turn this street into a cyberpunk city at night. Dark sky, no daylight, the buildings "
        "dark except for their lights. Add many crisp, bright, saturated neon signs, vertical "
        "shop boards with Japanese and Chinese characters, holographic billboards and LED "
        "strips on the building fronts, cables strung overhead, wet asphalt reflecting "
        "magenta, cyan and orange neon. Calm clear air. Keep the street layout and the shapes "
        "of the buildings. Sharp, photorealistic."
    ),
    "sunlight": (
        "Relight this street photo as a clear, sunny late morning. Warm direct sunlight on the "
        "building fronts that face the sun, crisp natural shadows cast by buildings, posts, "
        "cars and people, the shaded sides cool and a little darker, a clear blue sky with a "
        "few small white clouds. Change only the light; do not add or remove anything. "
        f"{KEEP} Sharp, photorealistic photograph."
    ),
    "autumn": (
        "Turn this street photo into a crisp autumn afternoon. Trees that are already there "
        "have golden, orange and red leaves, and fallen leaves lie scattered on the pavement "
        "and gathered along the kerbs. Low warm sun, long soft shadows, people in coats and "
        "scarves. Calm clear air. Do not add new trees or anything else. "
        f"{KEEP} Sharp, photorealistic photograph."
    ),
    "film-noir": (
        "Turn this street photo into a 1940s film noir night scene in black and white. Dark "
        "night sky, hard chiaroscuro light from the street lamps, deep black shadows, bright "
        "pools of lamp light on the pavement, lit windows, the cobbles shining as if after "
        "rain. Calm clear air, grainy 35mm film. "
        f"{KEEP} Black-and-white photograph, no colour."
    ),
    "watercolour": (
        "Repaint this street photo as a loose watercolour painting on cold-press paper: "
        "wet-on-wet washes, bleeding pigment, soft ink linework, white paper showing through "
        "in the sky and the highlights, delicate colours. Keep the street layout, the camera "
        "view and the shapes of the buildings. It must look painted by hand, not like a "
        "photograph."
    ),
    "oil-painting": (
        "Repaint this street photo as an impressionist oil painting in the style of Monet: "
        "thick impasto brush strokes, visible palette-knife texture and canvas weave, rich "
        "vibrant colours, soft light. Keep the street layout, the camera view and the shapes "
        "of the buildings. An oil painting, not a photograph."
    ),
    "ukiyo-e": (
        "Repaint this street as a Japanese ukiyo-e woodblock print in the style of Hiroshige: "
        "flat areas of colour, bold black outlines, a limited palette of indigo, vermilion "
        "and cream, washi paper grain, stylised clouds in the sky. Keep the street layout, "
        "the camera view and the shapes of the buildings. A woodblock print, not a photograph."
    ),
    "pixel-art": (
        "Redraw this street as 16-bit pixel art, a retro video game background: chunky "
        "visible square pixels, a limited palette of about 32 colours, dithering, crisp hard "
        "edges, no smooth gradients. Keep the street layout, the camera view and the shapes "
        "of the buildings. Pixel art, not a photograph."
    ),
}


def prompt_for(preset: str | None, prompt: str = "") -> str:
    """The instruction sent to the model: a preset's own, or a typed description wrapped so
    the model keeps the street. Unlike the presets, a typed look gets the air it asks for
    from the model (a "foggy morning" came back foggy despite "calm clear air"), so the
    viewer adds no fog to it (looks/effects.ts)."""
    if preset:
        return PROMPTS[preset]
    return (
        f"Change this street photo to show: {prompt.strip()}. {KEEP} "
        "The result keeps the same street, seen from the same spot."
    )
