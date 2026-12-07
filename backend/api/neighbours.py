"""Consistent looks while walking (12-01): looks that take after a pano's styled neighbours.

Outside a tour every pano's look was made on its own, so neighbours disagreed (snow patches,
sky, brush strokes, lit windows) and walking swapped one for the other. Two helpers, both on
top of the tour's shared-street bake (pipeline/appearance.py):

- **Borrowed** (`borrow`): a pano without a look gets one baked from the stored looks of
  nearby panos of the same preset, through calibrated depth: each surface takes the look of
  the neighbour that saw it closest, the sky the oldest neighbour's (one sky for the area).
  No model call and no quota. The near ground under the camera, which neighbours saw only
  from afar, is trusted further than in a tour (BORROW_MAG), since there is no own look to
  fill in: a softer ground beats bare street. Hosted Snow is then finished on this pano's
  photo like any Snow look, except that up-facing surfaces the neighbours saw keep their
  finished snow as it is (re-deciding snow against this photo moved it from pano to pano).
  Refused when the neighbours saw too little of the view.
- **With a reference** (`make_with_reference`): "Make it here" next to a styled pano shows
  the model that pano's look carried into this view (as tour keyframes are shown the street
  so far), colour-locks the result to it and takes its sky where it saw the sky.

- **The street under the rider** (`clean_nadir`, 12-01): the neighbours' photos fill in
  the ground where the person who took the photos is (pipeline/nadir.py); saved as
  nadir.png next to the depth, shown by the viewer and used for every new look.

Both looks keep the look's base params and add `consistency` ("borrowed" / "neighbour") and an
`anchor`, so they are cached apart from independent looks and from each other; the frontend
shows a real look first and a borrowed one only when there is none.
"""

from __future__ import annotations

import hashlib
import json
import time
from dataclasses import dataclass, replace
from typing import Any, Callable

import cv2
import numpy as np

from backend.api import mapillary
from backend.api.cache import pano_dir, sha1_bytes
from backend.api.depth_service import decode_equirect
from backend.api.jobs import Job, JobContext, JobQueue
from backend.api.looks_service import LooksService
from backend.pipeline import hosted, nadir, snow
from backend.pipeline.appearance import APPEARANCE_VERSION, Keyframe, bake
from backend.pipeline.consistency import Pose, colour_lock, stop_pose
from backend.pipeline.depth import SKY_M, load_depth_png
from backend.pipeline.lama import Inpainter
from backend.pipeline.stylize import BadParams, LookParams

BORROW_VERSION = "borrow-v2"  # v2: Snow keeps the neighbours' finished snow on the ground
BORROW_SIZE = (2048, 1024)
BORROW_MAG = (4.0, 8.0)  # keyframe/stop distance ratios: full trust below, none above
MAX_SOURCES = 4
MAX_SOURCE_M = 40.0  # neighbours farther than this are ignored
MIN_SHARED = 0.3  # share of the view the neighbours must cover for a borrowed look
MAX_NADIR_M = 12.0  # neighbours that can see the ground under the rider
MAX_NADIR_SOURCES = 3
# Shown to the model with a reference image (same wording as the tour keyframes).
REFERENCE_HINT = (
    "The second image shows this same view already restyled: match its style, colours, light, "
    "weather and sky exactly wherever it shows the same things."
)


class NotEnough(ValueError):
    """The neighbours can't make this look (none usable, or they saw too little of it)."""


@dataclass(frozen=True)
class Placed:
    """A pano where the viewer puts it (Mapillary computed position and rotation)."""

    pano_id: str
    lat: float
    lng: float
    heading: float
    rotation: list[float] | None
    key: str | None = None  # its look, for a source

    @staticmethod
    def from_dict(d: Any, need_key: bool = False) -> Placed:
        try:
            rot = d.get("rotation")
            p = Placed(
                str(d["panoId"]),
                float(d["lat"]),
                float(d["lng"]),
                float(d.get("heading") or 0.0),
                None if rot is None else [float(x) for x in rot][:3],
                (str(d["key"]) if d.get("key") else None),
            )
        except (AttributeError, KeyError, TypeError, ValueError) as err:
            raise BadParams(f"bad pano placement: {err}") from err
        if not p.pano_id.isalnum() or (p.key is not None and not p.key.isalnum()):
            raise BadParams("bad pano id or look key")
        if need_key and p.key is None:
            raise BadParams("a source needs its look key")
        return p

    def pose(self, origin: tuple[float, float]) -> Pose:
        return stop_pose(origin, self.lat, self.lng, self.heading, self.rotation)


def base_of(params: dict[str, Any]) -> dict[str, Any]:
    """What makes two looks the same look, whatever consistency made them."""
    return {k: v for k, v in params.items() if k not in ("consistency", "anchor")}


def distance_m(a: Placed, b: Placed) -> float:
    return float(np.linalg.norm(b.pose((a.lat, a.lng)).position))


class NeighbourLooks:
    def __init__(
        self, looks: LooksService, jobs: JobQueue, load_inpainter: Callable[[], Inpainter | None] | None = None
    ) -> None:
        self.looks = looks
        self.jobs = jobs
        self._load_inpainter = load_inpainter
        self._inpainter: Inpainter | None = None

    def _inpaint(self) -> Inpainter | None:
        """LaMa for the street under the rider, loaded on first use (None: Telea)."""
        if self._load_inpainter is not None:
            self._inpainter, self._load_inpainter = self._load_inpainter(), None
        return self._inpainter

    # ------------------------------------------------------------------ shared helpers

    def _image(self, pano_id: str, image: bytes | None) -> bytes:
        if image is not None:
            return image
        stored = pano_dir(self.looks.data_dir, pano_id) / "equirect.jpg"
        return stored.read_bytes() if stored.exists() else mapillary.image_bytes(pano_id)

    def _depth(self, pano_id: str) -> np.ndarray | None:
        if self.looks.depth.info(pano_id) is None:
            return None
        try:
            return load_depth_png(self.looks.depth.paths(pano_id)[0])
        except (OSError, ValueError):
            return None

    def _rig(self, pano_id: str) -> np.ndarray | None:
        path = pano_dir(self.looks.data_dir, pano_id) / "rig.png"
        mask = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE) if path.exists() else None
        return None if mask is None else mask > 127

    def _source(self, src: Placed, params: LookParams) -> dict[str, Any] | None:
        """The source's stored look if it is a real look of the same kind and has depth."""
        assert src.key is not None
        info = self.looks.stored(src.pano_id, src.key)
        if info is None or base_of(info.get("params", {})) != base_of(params.to_dict()):
            return None
        if info["params"].get("consistency") == "borrowed" or self.looks.depth.info(src.pano_id) is None:
            return None
        return info

    def _keyframe(self, src: Placed, origin: tuple[float, float]) -> Keyframe:
        assert src.key is not None
        depth = self._depth(src.pano_id)
        if depth is None:
            raise NotEnough(f"No depth for {src.pano_id}")
        return Keyframe(self.looks.read_rgb(src.pano_id, src.key), depth, src.pose(origin), self._rig(src.pano_id))

    # ------------------------------------------------------------------ borrowed looks

    def borrow(
        self, at: Placed, params: LookParams, sources: list[Placed], image: bytes | None = None
    ) -> tuple[Job | None, dict[str, Any] | None]:
        """A look for `at` baked from its neighbours' looks. (None, info) when stored; else
        (job, None). Raises NotEnough when no source is usable."""
        if params.consistency is not None:
            raise BadParams("borrow takes the look's own params")
        usable = []
        for src in sources[: MAX_SOURCES * 2]:
            info = self._source(src, params)
            if info is not None and distance_m(at, src) <= MAX_SOURCE_M and src.pano_id != at.pano_id:
                usable.append((info.get("createdAt", 0.0), src))
        if not usable:
            raise NotEnough("No styled neighbour with depth nearby")
        # Oldest first: the first source that sees the sky gives it (one sky for the area).
        usable.sort(key=lambda x: (x[0], x[1].pano_id))
        chosen = [s for _, s in sorted(usable[:MAX_SOURCES], key=lambda x: (x[0], x[1].pano_id))]
        anchor = hashlib.sha1(
            ("|".join(f"{s.pano_id}:{s.key}" for s in chosen) + APPEARANCE_VERSION + BORROW_VERSION).encode()
        ).hexdigest()
        borrowed = replace(params, consistency="borrowed", anchor=anchor)
        info = self.looks.find(at.pano_id, borrowed)
        if info is not None:
            return None, info

        def run(ctx: JobContext) -> dict[str, Any]:
            t0 = time.perf_counter()
            ctx.progress(0.05, "reading the neighbours")
            data = self._image(at.pano_id, image)
            rgb = self.looks.without_rider(at.pano_id, decode_equirect(data, snow.MAX_WIDTH))
            sha1 = sha1_bytes(data)
            depth = self.looks.depth_for(ctx, at.pano_id, rgb, sha1, lambda f, m: ctx.progress(0.05 + 0.4 * f, m))
            origin = (at.lat, at.lng)
            keyframes = [self._keyframe(s, origin) for s in chosen]
            ctx.raise_if_cancelled()
            ctx.progress(0.5, "baking")
            w, h = BORROW_SIZE
            baked = bake(rgb, depth, at.pose(origin), keyframes, w, h, order=list(range(len(keyframes))), mag=BORROW_MAG)
            shared = float(baked.shared.mean())
            if shared < MIN_SHARED:
                raise NotEnough(f"The neighbours saw {shared:.0%} of this view (needs {MIN_SHARED:.0%})")
            ctx.progress(0.75, "finishing")
            # Snow: the neighbours' finished snow is kept where they saw the surface well.
            final, finish = self.looks.finish_on_photo(
                at.pano_id, rgb, baked.rgb, borrowed, trusted=baked.shared, align=False
            )
            key = self.looks.key_for(sha1, borrowed)
            return self.looks.save(
                at.pano_id, key, final, borrowed, sha1,
                {"shared": round(shared, 3), "width": w, "height": h, **finish},
                f"borrowed ({BORROW_VERSION})", time.perf_counter() - t0,
                extra={"borrowed": {"version": BORROW_VERSION, "sources": [{"panoId": s.pano_id, "key": s.key} for s in chosen]}},
            )

        # Depth may have to be computed: the GPU lane, unless it is already stored.
        lane = "light" if self.looks.depth.info(at.pano_id) is not None else "gpu"
        return self.jobs.submit("borrow", f"borrow:{at.pano_id}:{anchor}", run, lane=lane), None

    # ------------------------------------------------------------------ the street under the rider

    def nadir_info(self, pano_id: str) -> dict[str, Any] | None:
        """The stored result for the current version: a patch, or why there is none."""
        path = self.looks.nadir_path(pano_id).with_suffix(".json")
        try:
            info = json.loads(path.read_text())
        except (OSError, json.JSONDecodeError):
            return None
        made = info.get("rejected") or self.looks.nadir_path(pano_id).exists()
        return info if info.get("version") == nadir.NADIR_VERSION and made else None

    def clean_nadir(self, at: Placed, neighbours: list[Placed]) -> tuple[Job | None, dict[str, Any] | None]:
        """nadir.png for `at` from its neighbours (those with depth, within MAX_NADIR_M).
        (None, info) when stored; else (job, None). Raises NotEnough without depth here."""
        info = self.nadir_info(at.pano_id)
        if info is not None:
            return None, info
        if self._depth(at.pano_id) is None:
            raise NotEnough(f"No depth for {at.pano_id} yet")
        usable = sorted(
            (n for n in neighbours if n.pano_id != at.pano_id and distance_m(at, n) <= MAX_NADIR_M
             and self.looks.depth.info(n.pano_id) is not None),
            key=lambda n: distance_m(at, n),
        )[:MAX_NADIR_SOURCES]

        def run(ctx: JobContext) -> dict[str, Any]:
            t0 = time.perf_counter()
            origin = (at.lat, at.lng)
            ctx.progress(0.05, "reading the neighbours")
            photo = decode_equirect(self._image(at.pano_id, None))
            depth = self._depth(at.pano_id)
            assert depth is not None
            near = []
            for n in usable:
                ctx.raise_if_cancelled()
                n_depth = self._depth(n.pano_id)
                if n_depth is not None:
                    near.append(nadir.Neighbour(
                        decode_equirect(self._image(n.pano_id, None)), n_depth, n.pose(origin), self._rig(n.pano_id)
                    ))
            ctx.progress(0.3, "lining up the neighbours")
            patch, stats = nadir.clean_nadir(photo, depth, at.pose(origin), self._rig(at.pano_id), near, self._inpaint())
            info = {
                **stats,
                "panoId": at.pano_id,
                "url": None if stats.get("rejected") else f"/panos/{at.pano_id}/nadir.png",
                "sources": [n.pano_id for n in usable],
                "seconds": round(time.perf_counter() - t0, 2),
                "createdAt": time.time(),
                # Licensing: the patch is made from these CC-BY-SA photos.
                "derivedFrom": [f"data/panos/{p} (see meta.json for attribution)" for p in [at.pano_id, *(n.pano_id for n in usable)]],
            }
            nadir.save(self.looks.nadir_path(at.pano_id).parent, patch, info)
            return info

        return self.jobs.submit("nadir", f"nadir:{at.pano_id}", run, lane="light"), None

    # ------------------------------------------------------------------ with a reference

    def make_with_reference(
        self, at: Placed, params: LookParams, ref: Placed, image: bytes
    ) -> tuple[Job | None, dict[str, Any] | None]:
        """A hosted look for `at` made with `ref`'s look (carried into this view) as the
        reference. Falls back to the plain request when the reference can't be used."""
        if params.engine != "hosted" or params.consistency is not None:
            return self.looks.request(at.pano_id, image, params)
        if self._source(ref, params) is None or distance_m(at, ref) > MAX_SOURCE_M:
            return self.looks.request(at.pano_id, image, params)
        assert ref.key is not None
        made = replace(params, consistency="neighbour", anchor=ref.key)
        info = self.looks.find(at.pano_id, made)
        if info is not None:
            return None, info
        rgb = self.looks.without_rider(at.pano_id, decode_equirect(image, snow.MAX_WIDTH))
        sha1 = sha1_bytes(image)
        key = self.looks.key_for(sha1, made)
        info = self.looks.stored(at.pano_id, key)
        if info is not None:
            return None, info
        self.looks.editor()  # fail before queueing: no keys
        self.looks.ledger.check(hosted.neurons_for(self.looks.hosted_version, [(496, 240)] * 3, *hosted.HOSTED_SIZE))

        def run(ctx: JobContext) -> dict[str, Any]:
            ctx.progress(0.02, "carrying the neighbour's look here")
            depth = self.looks.depth_for(ctx, at.pano_id, rgb, sha1, lambda f, m: None)
            origin = (at.lat, at.lng)
            w, h = hosted.HOSTED_SIZE
            baked = bake(rgb, depth, at.pose(origin), [self._keyframe(ref, origin)], w, h)
            rw, rh = hosted.input_size(w, h)
            refs = [cv2.resize(baked.rgb, (rw, rh), interpolation=cv2.INTER_AREA)]
            d = cv2.resize(depth.astype(np.float32), (w, h), interpolation=cv2.INTER_NEAREST)
            # The neighbour's sky wherever it saw the sky: one sky for the area.
            sky = ((d >= SKY_M * 0.99) & (baked.shared > 0.5)).astype(np.float32)
            sky = cv2.GaussianBlur(sky, (0, 0), 2.0)[..., None]

            def post(x: np.ndarray) -> np.ndarray:
                x = cv2.resize(colour_lock(x, baked.rgb, 0.5), (w, h), interpolation=cv2.INTER_AREA)
                return np.clip(x * (1 - sky) + baked.rgb * sky, 0, 255).astype(np.uint8)

            info, _ = self.looks.make(
                ctx, at.pano_id, rgb, sha1, made, key, refs=refs, prompt_extra=REFERENCE_HINT, post=post,
                extra={"neighbour": {"panoId": ref.pano_id, "key": ref.key, "shared": round(float(baked.shared.mean()), 3)}},
            )
            return info

        lane = "light" if self.looks.depth.info(at.pano_id) is not None else "gpu"
        return self.jobs.submit("look", f"look:{at.pano_id}:{key}", run, lane=lane), None
