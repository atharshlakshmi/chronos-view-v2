"""Looks (Stage 5) as cached background jobs.

A look is data/panos/<id>/looks/<key>.jpg plus <key>.json (params, provenance, timing), with
key = cache_key(image sha1, "look", params, model version). looks/index.json lists a pano's
looks so the frontend (or the Vite dev store, with the backend offline) can find one by its
params without uploading the image. Depth is computed first, in the same job, if missing.

Stage 5b: params with engine "hosted" are made by the image-edit model behind the free API
(pipeline/hosted.py) in ~10 s, with no depth or GPU needed; their model version is the hosted
one, so they never mix with local looks in the cache.
"""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import cv2

from backend.api.cache import cache_key, pano_dir, sha1_bytes, write_json_atomic
from backend.api.depth_service import MAX_INPUT_WIDTH, DepthService, decode_equirect
from backend.api.jobs import Job, JobCancelled, JobContext, JobQueue
from backend.eval.timing import TimingSink, timed
from backend.pipeline import hosted, nadir, snow
from backend.pipeline.depth import load_depth_png
from backend.pipeline.stylize import (
    PRESETS,
    STYLIZE_VERSION,
    Cancelled,
    LookParams,
    Stylizer,
    LookResult,
    stylize_pano,
)

JPEG_QUALITY = 90
Progress = Callable[[float, str], None]


class LooksService:
    def __init__(
        self,
        data_dir: Path,
        jobs: JobQueue,
        depth: DepthService,
        load_model: Callable[[], Stylizer],
        model_version: str,
        timings: TimingSink | None = None,
        load_editor: Callable[[], hosted.EditModel] | None = None,
        hosted_model: str = hosted.DEFAULT_MODEL,
    ) -> None:
        self.data_dir = data_dir
        self.jobs = jobs
        self.depth = depth
        self._load_model = load_model
        self._model: Stylizer | None = None
        self._model_lock = threading.Lock()
        self._index_lock = threading.Lock()
        self.model_version = f"{STYLIZE_VERSION}|{model_version}"
        self.hosted_version = f"{hosted.HOSTED_VERSION}|{hosted.MODELS.get(hosted_model, hosted_model)}"
        self.timings = timings
        self._load_editor = load_editor
        self._editor: hosted.EditModel | None = None
        self._ledger = hosted.QuotaLedger(data_dir / "eval" / "quota.json")

    @property
    def model_loaded(self) -> bool:
        return self._model is not None

    def version_for(self, params: LookParams) -> str:
        return self.hosted_version if params.engine == "hosted" else self.model_version

    @property
    def ledger(self) -> hosted.QuotaLedger:
        return self._ledger

    def editor(self) -> hosted.EditModel:
        """The hosted model; raises MissingCredentials when .env has no Cloudflare keys."""
        with self._model_lock:
            if self._editor is None:
                if self._load_editor is not None:
                    self._editor = self._load_editor()
                else:
                    self._editor = hosted.CloudflareEditor.from_env(ledger=self._ledger)
            return self._editor

    def hosted_available(self) -> bool:
        try:
            self.editor()
        except hosted.MissingCredentials:
            return False
        return True

    @staticmethod
    def presets() -> list[dict[str, Any]]:
        return [{"id": p.id, "label": p.label, "strength": p.strength} for p in PRESETS.values()]

    def looks_dir(self, pano_id: str) -> Path:
        return pano_dir(self.data_dir, pano_id) / "looks"

    def list(self, pano_id: str) -> list[dict[str, Any]]:
        """Looks for this pano made by the current model (newest first)."""
        index = self.looks_dir(pano_id) / "index.json"
        try:
            looks = json.loads(index.read_text()).get("looks", [])
        except (OSError, json.JSONDecodeError):
            return []
        return [
            info
            for info in looks
            if info.get("modelVersion") in (self.model_version, self.hosted_version)
            and (self.looks_dir(pano_id) / f"{info.get('key')}.jpg").exists()
        ]

    def find(self, pano_id: str, params: LookParams) -> dict[str, Any] | None:
        want = params.to_dict()
        return next((i for i in self.list(pano_id) if i.get("params") == want), None)

    def path(self, pano_id: str, key: str) -> Path:
        if not key.isalnum():
            raise ValueError("Bad look key")
        return self.looks_dir(pano_id) / f"{key}.jpg"

    def request(
        self, pano_id: str, image: bytes | None, params: LookParams, force: bool = False
    ) -> tuple[Job | None, dict[str, Any] | None]:
        """(None, info) when cached; else (job, None). Raises BadImage / FileNotFoundError."""
        if not force:
            info = self.find(pano_id, params)
            if info is not None:
                return None, info
        if image is None:
            stored = pano_dir(self.data_dir, pano_id) / "equirect.jpg"
            if not stored.exists():
                raise FileNotFoundError(f"No image for {pano_id}: upload one or Export the pano first")
            image = stored.read_bytes()
        # Hosted Snow is finished on the photo at up to 4096 px (pipeline/snow.py).
        rgb = self.without_rider(pano_id, decode_equirect(image, snow.MAX_WIDTH if params.engine == "hosted" else MAX_INPUT_WIDTH))
        image_sha1 = sha1_bytes(image)
        key = self.key_for(image_sha1, params)
        if params.engine == "hosted":
            # Fail before queueing: no keys, or today's free quota is used up.
            self.editor()
            self._ledger.check(hosted.neurons_for(self.hosted_version, [(496, 240)] * 2, *hosted.HOSTED_SIZE))
        if not force:
            info = self.stored(pano_id, key)
            if info is not None:
                return None, info
        job = self.jobs.submit(
            "look",
            f"look:{pano_id}:{key}",
            lambda ctx: self.make(ctx, pano_id, rgb, image_sha1, params, key)[0],
            # Hosted looks only wait on the network: their own lane, so they never queue
            # behind depth or a tour on the GPU (tours call make() inside their own job).
            lane="light" if params.engine == "hosted" else "gpu",
        )
        return job, None

    def key_for(self, image_sha1: str, params: LookParams) -> str:
        return cache_key(image_sha1, "look", params.to_dict(), self.version_for(params))

    def stored(self, pano_id: str, key: str) -> dict[str, Any] | None:
        """A finished look by key (re-indexed if index.json lost it)."""
        meta = self.looks_dir(pano_id) / f"{key}.json"
        if not (meta.exists() and self.path(pano_id, key).exists()):
            return None
        try:
            info = json.loads(meta.read_text())
        except (OSError, json.JSONDecodeError):
            return None
        self._index(pano_id, info)
        return info

    def read_rgb(self, pano_id: str, key: str) -> Any:
        bgr = cv2.imread(str(self.path(pano_id, key)), cv2.IMREAD_COLOR)
        if bgr is None:
            raise FileNotFoundError(f"Look {key} of {pano_id} is missing")
        return cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)

    def _model_ready(self, ctx: JobContext) -> Stylizer:
        with self._model_lock:
            if self._model is None:
                ctx.progress(0.02, "loading style model (first run downloads ~2.6 GB)")
                with timed("look.model_load", self.timings):
                    self._model = self._load_model()
            return self._model

    def depth_for(
        self, ctx: JobContext, pano_id: str, rgb: Any, image_sha1: str, progress: Progress
    ) -> Any:
        """The pano's depth (metres), computed now if missing."""
        if self.depth.info(pano_id) is None:
            self.depth.compute(ctx, pano_id, rgb, image_sha1, progress=progress)
        ctx.raise_if_cancelled()
        depth_png, _ = self.depth.paths(pano_id)
        return load_depth_png(depth_png)

    def make(
        self,
        ctx: JobContext,
        pano_id: str,
        rgb: Any,
        image_sha1: str,
        params: LookParams,
        key: str,
        span: tuple[float, float] = (0.0, 1.0),
        warped: tuple[Any, Any] | None = None,
        post: Callable[[Any], Any] | None = None,
        extra: dict[str, Any] | None = None,
        refs: list[Any] | None = None,
        prompt_extra: str = "",
        finish: bool = True,
    ) -> tuple[dict[str, Any], Any]:
        """Make and store one look inside a running job; progress maps into `span`.
        Returns (info, rgb). `post` adjusts the result (tour colour lock). Hosted only:
        `refs` are extra reference images (equirects in the stop's frame, under the input
        limit) and `prompt_extra` is appended to the preset's prompt; both must be reflected
        in `params` (e.g. consistency/anchor) so the cache key changes with them. `finish`
        puts a hosted Snow look onto the photo itself (`finish_on_photo`); shared tours
        finish only the baked stop, not the looks they bake from."""
        a, b = span
        t0 = time.perf_counter()
        try:
            if params.engine == "hosted":
                editor = self.editor()
                model_id = getattr(editor, "model_id", "hosted")
                ctx.progress(a + (b - a) * 0.05, "sending to the model")
                with timed("look.hosted", self.timings, panoId=pano_id, preset=params.preset or "custom"):
                    res = hosted.hosted_look(
                        rgb,
                        f"{hosted.prompt_for(params.preset, params.prompt)} {prompt_extra}".strip(),
                        editor,
                        refs=refs,
                        out_size=hosted.HOSTED_SIZE,
                        seed=params.seed,
                        progress=lambda f, m: ctx.progress(a + (b - a) * (0.05 + 0.93 * f), m),
                        cancelled=ctx.cancelled,
                    )
                result = LookResult(res.rgb, res.stats)
            else:
                depth_m = self.depth_for(
                    ctx, pano_id, rgb, image_sha1, lambda f, m: ctx.progress(a + (b - a) * 0.2 * f, m)
                )
                model = self._model_ready(ctx)
                model_id = getattr(model, "model_id", "unknown")
                ctx.progress(a + (b - a) * 0.22, "styling")
                with timed("look.pano", self.timings, panoId=pano_id, preset=params.preset or "custom"):
                    result = stylize_pano(
                        rgb,
                        depth_m,
                        params,
                        model,
                        progress=lambda f, m: ctx.progress(a + (b - a) * (0.22 + 0.76 * f), m),
                        cancelled=ctx.cancelled,
                        warped=warped,
                    )
        except (Cancelled, hosted.Cancelled) as err:
            raise JobCancelled() from err
        ctx.raise_if_cancelled()
        if post is not None:
            result.rgb = post(result.rgb)
        if finish:
            raw = result.rgb
            result.rgb, extra_stats = self.finish_on_photo(pano_id, rgb, result.rgb, params)
            if extra_stats:
                # The model's own picture, so the finish can be redone without a new call.
                self.save_model_rgb(pano_id, key, raw)
            result.stats = {**result.stats, **extra_stats}
        info = self.save(
            pano_id, key, result.rgb, params, image_sha1, result.stats, model_id, time.perf_counter() - t0, extra
        )
        return info, result.rgb

    def save_model_rgb(self, pano_id: str, key: str, rgb: Any) -> None:
        out = self.looks_dir(pano_id) / f"{key}.model.jpg"
        out.parent.mkdir(parents=True, exist_ok=True)
        cv2.imwrite(str(out), cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, JPEG_QUALITY])

    def nadir_path(self, pano_id: str) -> Path:
        return pano_dir(self.data_dir, pano_id) / "nadir.png"

    def without_rider(self, pano_id: str, rgb: Any) -> Any:
        """The photo with the street under the rider (nadir.png, api/neighbours.py) laid over
        it, so new looks are made without the person who took the photos. Unchanged if none."""
        patch = cv2.imread(str(self.nadir_path(pano_id)), cv2.IMREAD_UNCHANGED)
        if patch is None or patch.ndim != 3 or patch.shape[2] != 4:
            return rgb
        return nadir.apply_patch(rgb, cv2.cvtColor(patch, cv2.COLOR_BGRA2RGBA))

    def finish_on_photo(
        self, pano_id: str, photo: Any, look: Any, params: LookParams, **opts: Any
    ) -> tuple[Any, dict[str, Any]]:
        """Hosted Snow (12-01): the look's snow and light put on the photo itself, at the
        photo's resolution, so the city stays the original (pipeline/snow.py). Other looks
        pass through."""
        if params.engine != "hosted" or params.preset != "snow":
            return look, {}
        depth_m = None
        if self.depth.info(pano_id) is not None:
            try:
                depth_m = load_depth_png(self.depth.paths(pano_id)[0])
            except (OSError, ValueError):
                depth_m = None
        return snow.snow_on_photo(photo, look, depth_m, **opts)

    def save(
        self,
        pano_id: str,
        key: str,
        rgb: Any,
        params: LookParams,
        image_sha1: str,
        stats: dict[str, Any],
        model_id: str,
        seconds: float,
        extra: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Store a finished look (JPEG + JSON + index entry) and return its info."""
        out = self.path(pano_id, key)
        out.parent.mkdir(parents=True, exist_ok=True)
        tmp = out.with_suffix(".tmp.jpg")
        bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
        if not cv2.imwrite(str(tmp), bgr, [cv2.IMWRITE_JPEG_QUALITY, JPEG_QUALITY]):
            raise OSError(f"Could not write {out}")
        tmp.replace(out)
        info = {
            "panoId": pano_id,
            "key": key,
            "url": f"/panos/{pano_id}/looks/{key}.jpg",
            "params": params.to_dict(),
            "label": PRESETS[params.preset].label if params.preset else params.prompt[:40],
            "modelVersion": self.version_for(params),
            "model": model_id,
            "imageSha1": image_sha1,
            "stats": stats,
            "seconds": round(seconds, 2),
            "createdAt": time.time(),
            # Licensing: a look is a derivative of a CC-BY-SA photo; meta.json holds the credit.
            "derivedFrom": f"data/panos/{pano_id} (see meta.json for attribution)",
            **(extra or {}),
        }
        write_json_atomic(out.with_suffix(".json"), info)
        self._index(pano_id, info)
        return info

    def _index(self, pano_id: str, info: dict[str, Any]) -> None:
        index = self.looks_dir(pano_id) / "index.json"
        with self._index_lock:
            try:
                looks = json.loads(index.read_text()).get("looks", [])
            except (OSError, json.JSONDecodeError):
                looks = []
            looks = [i for i in looks if i.get("key") != info["key"]]
            looks.insert(0, info)
            write_json_atomic(index, {"panoId": pano_id, "looks": looks})
