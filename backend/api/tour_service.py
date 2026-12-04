"""Tours (Stage 6): a saved route plus one vibe, generated stop by stop as one job.

Routes live in data/routes/<id>.json:
  {id, name, createdAt, stops: [{panoId, lat, lng, heading, rotation?, capturedAt,
   attribution, ...}], looks: [{id, label, vibe, consistency, stops: {panoId: {key, url,
   warpError?}}, meanWarpError}]}
`looks` is the manifest the frontend uses to show a tour's looks while walking (and with
the backend offline). Stops run in walking order; each finished stop is published at once
so the walk can start early. Re-running a tour skips finished stops (looks are cached by
key; with warp-and-refine the key includes the previous stop's look, so a chain resumes
exactly). Images come from data/panos/<id>/equirect.jpg, else Mapillary (token in .env).
"""

from __future__ import annotations

import hashlib
import json
import math
import threading
import time
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from backend.api import mapillary
from backend.api.cache import pano_dir, sha1_bytes, valid_pano_id, write_json_atomic
from backend.api.depth_service import decode_equirect
from backend.api.jobs import Job, JobContext, JobQueue
from backend.api.looks_service import LooksService
from backend.pipeline import hosted
from backend.pipeline.appearance import APPEARANCE_VERSION, Keyframe, bake, keyframe_indices
from backend.pipeline.consistency import (
    colour_lock,
    refine_mask,
    stop_pose,
    sun_in_image,
    warp_error,
    warp_to,
)
from backend.pipeline.stylize import (
    CONSISTENCY,
    PRESETS,
    SIZES,
    BadParams,
    LookParams,
    default_scope,
)

MAX_STOPS = 25
# Appended to a keyframe's prompt when it is shown the street's look so far (input_image_1).
REFERENCE_HINT = (
    "The second image shows this same view already restyled: match its style, colours, light, "
    "weather and sky exactly wherever it shows the same things."
)


class BadTour(ValueError):
    pass


def _vibe_id(vibe: dict[str, Any], consistency: str | None) -> str:
    payload = json.dumps({"vibe": vibe, "consistency": consistency}, sort_keys=True)
    return hashlib.sha1(payload.encode()).hexdigest()[:12]


def normalise_vibe(v: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(v, dict):
        raise BadTour("vibe must be an object")
    sun = v.get("sun")
    if sun is not None:
        try:
            sun = {"bearing": round(float(sun["bearing"])) % 360, "altitude": round(float(sun["altitude"]))}
        except (KeyError, TypeError, ValueError) as err:
            raise BadTour("vibe.sun needs bearing and altitude") from err
    out = {
        "preset": v.get("preset") or None,
        "prompt": str(v.get("prompt") or "").strip(),
        "seed": int(v.get("seed", 7)),
        "size": str(v.get("size") or "standard"),
        "sun": sun,
    }
    # Stage 5b: hosted looks (left out when unset, so older tour ids hold).
    if v.get("engine"):
        out["engine"] = str(v["engine"])
    # Validate through LookParams (same rules as single looks).
    try:
        LookParams.from_dict({k: out.get(k) for k in ("preset", "prompt", "seed", "size", "engine")})
    except BadParams as err:
        raise BadTour(str(err)) from err
    return out


def normalise_stops(stops: Any) -> list[dict[str, Any]]:
    if not isinstance(stops, list) or not 1 <= len(stops) <= MAX_STOPS:
        raise BadTour(f"A route needs 1–{MAX_STOPS} stops")
    out = []
    for s in stops:
        try:
            pid = str(s["panoId"])
            stop = {
                "panoId": pid,
                "lat": float(s["lat"]),
                "lng": float(s["lng"]),
                "heading": float(s.get("heading") or 0.0),
                "rotation": [float(x) for x in s["rotation"]] if s.get("rotation") else None,
                "capturedAt": s.get("capturedAt"),
                **({"sequence": str(s["sequence"])} if s.get("sequence") else {}),
                "attribution": str(s.get("attribution") or ""),
            }
        except (KeyError, TypeError, ValueError) as err:
            raise BadTour(f"Bad stop: {err}") from err
        if not valid_pano_id(pid):
            raise BadTour(f"Bad pano id {pid!r}")
        if stop["rotation"] is not None and len(stop["rotation"]) != 3:
            raise BadTour("rotation must be an axis-angle triple")
        out.append(stop)
    return out


class TourService:
    def __init__(self, data_dir: Path, jobs: JobQueue, looks: LooksService) -> None:
        self.data_dir = data_dir
        self.jobs = jobs
        self.looks = looks
        self._lock = threading.Lock()

    # ------------------------------------------------------------ routes

    def route_path(self, route_id: str) -> Path:
        if not valid_pano_id(route_id):
            raise BadTour("Bad route id")
        return self.data_dir / "routes" / f"{route_id}.json"

    def routes(self) -> list[dict[str, Any]]:
        out = []
        for p in sorted((self.data_dir / "routes").glob("*.json")):
            try:
                r = json.loads(p.read_text())
            except (OSError, json.JSONDecodeError):
                continue
            out.append(
                {
                    "id": r.get("id", p.stem),
                    "name": r.get("name", p.stem),
                    "stops": len(r.get("stops", [])),
                    "looks": [
                        {"id": lk["id"], "label": lk.get("label", "")} for lk in r.get("looks", [])
                    ],
                }
            )
        return out

    def route(self, route_id: str) -> dict[str, Any] | None:
        p = self.route_path(route_id)
        try:
            return json.loads(p.read_text())
        except (OSError, json.JSONDecodeError):
            return None

    def save_route(self, route: dict[str, Any]) -> dict[str, Any]:
        rid = str(route.get("id") or "")
        path = self.route_path(rid)
        stops = normalise_stops(route.get("stops"))
        with self._lock:
            old = self.route(rid) or {}
            ids = {st["panoId"] for st in stops}
            looks = []
            for lk in old.get("looks", []):
                # Keep what was made for stops still on the route.
                kept = {k: v for k, v in lk.get("stops", {}).items() if k in ids}
                if kept:
                    looks.append({**lk, "stops": kept})
            saved = {
                "id": rid,
                "name": str(route.get("name") or old.get("name") or rid)[:80],
                "createdAt": old.get("createdAt", time.time()),
                "stops": stops,
                "looks": looks,
            }
            write_json_atomic(path, saved)
        return saved

    def _record_look(self, route_id: str, entry: dict[str, Any]) -> None:
        with self._lock:
            r = self.route(route_id)
            if r is None:
                return
            looks = [lk for lk in r.get("looks", []) if lk["id"] != entry["id"]]
            r["looks"] = [entry, *looks]
            write_json_atomic(self.route_path(route_id), r)

    # ------------------------------------------------------------ tours

    def request(self, body: dict[str, Any], save: bool = True) -> Job:
        """Start a tour job. save=False runs the given stops without rewriting the stored
        route (e.g. a script trying the first few stops)."""
        route = body.get("route")
        if not isinstance(route, dict):
            raise BadTour("Missing route")
        consistency = body.get("consistency") or None
        if consistency is not None and consistency not in CONSISTENCY:
            raise BadTour(f"consistency must be one of {CONSISTENCY} or null")
        vibe = normalise_vibe(body.get("vibe"))
        if save:
            saved = self.save_route(route)
        else:
            self.route_path(str(route.get("id") or ""))
            saved = {**route, "stops": normalise_stops(route.get("stops"))}
        vid = _vibe_id(vibe, consistency)
        return self.jobs.submit(
            "tour",
            f"tour:{saved['id']}:{vid}",
            lambda ctx: self.run(ctx, saved, vibe, consistency, vid),
        )

    def _image(self, stop: dict[str, Any]) -> bytes:
        stored = pano_dir(self.data_dir, stop["panoId"]) / "equirect.jpg"
        if stored.exists():
            return stored.read_bytes()
        return mapillary.image_bytes(stop["panoId"])

    def run(
        self,
        ctx: JobContext,
        route: dict[str, Any],
        vibe: dict[str, Any],
        consistency: str | None,
        vid: str,
    ) -> dict[str, Any]:
        if consistency == "shared":
            return self.run_shared(ctx, route, vibe, vid)
        stops = route["stops"]
        n = len(stops)
        origin = (stops[0]["lat"], stops[0]["lng"])
        width, height = SIZES[vibe["size"]]
        label = PRESETS[vibe["preset"]].label if vibe["preset"] else vibe["prompt"][:40]
        if vibe["preset"] and vibe["prompt"]:
            label = f"{label}: {vibe['prompt'][:30]}"
        done: dict[str, dict[str, Any]] = {}
        failed: dict[str, str] = {}
        prev: dict[str, Any] | None = None
        key_rgb = None
        t0 = time.time()
        for i, stop in enumerate(stops):
            ctx.raise_if_cancelled()
            pid = stop["panoId"]
            span = (i / n, (i + 1) / n)
            ctx.progress(span[0], f"stop {i + 1}/{n}")
            try:
                image = self._image(stop)
                rgb = self.looks.without_rider(stop["panoId"], decode_equirect(image))
            except Exception as err:  # noqa: BLE001 - skip the stop, keep the tour going
                failed[pid] = f"{type(err).__name__}: {err}"
                ctx.update({"failed": failed})
                prev = None  # the chain restarts after a gap
                continue
            image_sha1 = sha1_bytes(image)
            pose = stop_pose(origin, stop["lat"], stop["lng"], stop["heading"], stop["rotation"])
            sun = None
            if vibe["sun"]:
                az, el = sun_in_image(vibe["sun"]["bearing"], vibe["sun"]["altitude"], pose.world_to_cam)
                sun = {"azimuth": az, "elevation": el}
            params = LookParams.from_dict(
                {
                    "preset": vibe["preset"],
                    "prompt": vibe["prompt"],
                    "seed": vibe["seed"],
                    "size": vibe["size"],
                    "sun": sun,
                    "consistency": consistency,
                    "anchor": prev["key"] if (consistency and prev) else None,
                    "scope": default_scope(vibe["preset"], vibe["prompt"]),
                    "engine": vibe.get("engine"),
                }
            )
            key = self.looks.key_for(image_sha1, params)
            depth_m = self.looks.depth_for(
                ctx, pid, rgb, image_sha1, lambda f, m: ctx.progress(span[0], f"stop {i + 1}/{n}: {m}")
            )
            info = self.looks.stored(pid, key)
            if info is not None:
                out = self.looks.read_rgb(pid, key)
            else:
                warped = None
                if consistency and prev is not None:
                    look, valid = warp_to(prev["rgb"], prev["depth"], prev["pose"], depth_m, pose, width, height)
                    warped = (look, refine_mask(valid))
                post = None
                if consistency == "warp+colour" and key_rgb is not None:
                    ref = key_rgb
                    post = lambda x, ref=ref: colour_lock(x, ref)  # noqa: E731
                info, out = self.looks.make(
                    ctx,
                    pid,
                    rgb,
                    image_sha1,
                    params,
                    key,
                    span=span,
                    warped=warped,
                    post=post,
                    extra={"tour": route["id"], "attribution": stop["attribution"]},
                )
                # Carry on from the stored JPEG, so a resumed tour measures the same thing.
                out = self.looks.read_rgb(pid, key)
            entry: dict[str, Any] = {"key": info["key"], "url": info["url"]}
            if prev is not None:
                entry.update(warp_error(prev["rgb"], prev["depth"], prev["pose"], out, depth_m, pose))
            done[pid] = entry
            ctx.update({"stops": done, "failed": failed})
            prev = {"rgb": out, "depth": depth_m, "pose": pose, "key": info["key"]}
            key_rgb = key_rgb if key_rgb is not None else out
        errors = [e["warpError"] for e in done.values() if not math.isnan(e.get("warpError", math.nan))]
        manifest = {
            "id": vid,
            "label": label,
            "vibe": vibe,
            "consistency": consistency,
            "stops": done,
            "meanWarpError": round(sum(errors) / len(errors), 2) if errors else None,
            "createdAt": time.time(),
        }
        self._record_look(route["id"], manifest)
        summary = {
            "routeId": route["id"],
            "lookId": vid,
            "label": label,
            "consistency": consistency or "baseline",
            "stops": done,
            "failed": failed,
            "meanWarpError": manifest["meanWarpError"],
            "seconds": round(time.time() - t0, 1),
        }
        eval_log = self.data_dir / "eval" / "tours.jsonl"
        eval_log.parent.mkdir(parents=True, exist_ok=True)
        with eval_log.open("a") as f:
            f.write(json.dumps({k: v for k, v in summary.items() if k != "stops"}) + "\n")
        return summary

    # ------------------------------------------------------------ shared street (Stage 6c B)

    def run_shared(self, ctx: JobContext, route: dict[str, Any], vibe: dict[str, Any], vid: str) -> dict[str, Any]:
        """One look for the whole street (pipeline/appearance.py). Keyframes (every 4th stop
        and the last) are made first, each shown the street's look so far as a reference.
        Then every stop is baked: surfaces the keyframes saw well get their pixels (the same
        at every stop); the rest (near ground, rig, unseen corners) comes from the stop's own
        look, made with the shared view as its reference. All looks are cached by key, so a
        rerun resumes."""
        stops = route["stops"]
        n = len(stops)
        origin = (stops[0]["lat"], stops[0]["lng"])
        width, height = hosted.HOSTED_SIZE if vibe.get("engine") == "hosted" else SIZES[vibe["size"]]
        label = PRESETS[vibe["preset"]].label if vibe["preset"] else vibe["prompt"][:40]
        t0 = time.time()
        failed: dict[str, str] = {}
        loaded: dict[int, dict[str, Any]] = {}

        def load(i: int) -> dict[str, Any] | None:
            if i in loaded:
                return loaded[i]
            stop = stops[i]
            try:
                image = self._image(stop)
                rgb = self.looks.without_rider(stop["panoId"], decode_equirect(image))
                sha1 = sha1_bytes(image)
                depth_m = self.looks.depth_for(ctx, stop["panoId"], rgb, sha1, lambda f, m: None)
            except Exception as err:  # noqa: BLE001 - skip the stop, keep the tour going
                failed[stop["panoId"]] = f"{type(err).__name__}: {err}"
                ctx.update({"failed": failed})
                return None
            rig_png = pano_dir(self.data_dir, stop["panoId"]) / "rig.png"
            rig = cv2.imread(str(rig_png), cv2.IMREAD_GRAYSCALE) if rig_png.exists() else None
            pose = stop_pose(origin, stop["lat"], stop["lng"], stop["heading"], stop["rotation"])
            loaded[i] = {"rgb": rgb, "sha1": sha1, "depth": depth_m, "pose": pose, "rig": None if rig is None else rig > 127}
            return loaded[i]

        def params_for(anchor: str | None) -> LookParams:
            return LookParams.from_dict(
                {
                    "preset": vibe["preset"],
                    "prompt": vibe["prompt"],
                    "seed": vibe["seed"],
                    "size": vibe["size"],
                    "consistency": "shared",
                    "anchor": anchor,
                    "scope": None if vibe.get("engine") == "hosted" else default_scope(vibe["preset"], vibe["prompt"]),
                    "engine": vibe.get("engine"),
                }
            )

        def generate(i: int, st: dict[str, Any], params: LookParams, key: str, ref: Any, span: tuple[float, float], role: str) -> Any:
            """The stop's own look (cached by key), with `ref` as the reference image."""
            pid = stops[i]["panoId"]
            if self.looks.stored(pid, key) is None:
                refs = None
                if ref is not None:
                    rw, rh = hosted.input_size(width, height)
                    refs = [cv2.resize(ref, (rw, rh), interpolation=cv2.INTER_AREA)]
                first = first_look[0]
                self.looks.make(
                    ctx,
                    pid,
                    st["rgb"],
                    st["sha1"],
                    params,
                    key,
                    span=span,
                    refs=refs,
                    prompt_extra=REFERENCE_HINT if refs else "",
                    finish=False,  # the bake reads these at look size; the stop is finished below
                    post=(lambda x, ref=first: colour_lock(x, ref, 0.5)) if first is not None else None,
                    extra={"tour": route["id"], "attribution": stops[i]["attribution"], "role": role},
                )
            return self.looks.read_rgb(pid, key)

        kf_stops = keyframe_indices(n)
        if vibe.get("engine") == "hosted":
            self.looks.editor()
            self.looks.ledger.check(2 * hosted.neurons_for(self.looks.hosted_version, [(496, 240)] * 2, width, height))
        keyframes: list[Keyframe] = []
        kf_keys: list[str] = []
        kf_raw: dict[int, Any] = {}
        first_look: list[Any] = [None]
        for kn, i in enumerate(kf_stops):
            ctx.raise_if_cancelled()
            span = (0.4 * kn / len(kf_stops), 0.4 * (kn + 1) / len(kf_stops))
            ctx.progress(span[0], f"keyframe {kn + 1}/{len(kf_stops)} (stop {i + 1})")
            st = load(i)
            if st is None:
                continue
            params = params_for(kf_keys[-1] if kf_keys else None)
            key = self.looks.key_for(st["sha1"], params)
            ref = bake(st["rgb"], st["depth"], st["pose"], keyframes, width, height).rgb if keyframes else None
            look = generate(i, st, params, key, ref, span, "keyframe")
            first_look[0] = first_look[0] if first_look[0] is not None else look
            keyframes.append(Keyframe(look, st["depth"], st["pose"], st["rig"]))
            kf_keys.append(key)
            kf_raw[i] = look
        if not keyframes:
            raise BadTour("No stop could be loaded")

        bake_anchor = hashlib.sha1(("|".join(kf_keys) + APPEARANCE_VERSION).encode()).hexdigest()
        own_anchor = hashlib.sha1(("own|" + "|".join(kf_keys) + APPEARANCE_VERSION).encode()).hexdigest()
        done: dict[str, dict[str, Any]] = {}
        prev: dict[str, Any] | None = None
        for i, stop in enumerate(stops):
            ctx.raise_if_cancelled()
            span = (0.4 + 0.6 * i / n, 0.4 + 0.6 * (i + 1) / n)
            ctx.progress(span[0], f"stop {i + 1}/{n}")
            st = load(i)
            if st is None:
                prev = None
                continue
            pid = stop["panoId"]
            params = params_for(bake_anchor)
            key = self.looks.key_for(st["sha1"], params)
            info = self.looks.stored(pid, key)
            if info is None:
                if i in kf_raw:
                    own = kf_raw[i]
                else:
                    preview = bake(st["rgb"], st["depth"], st["pose"], keyframes, width, height).rgb
                    own_params = params_for(own_anchor)
                    own = generate(i, st, own_params, self.looks.key_for(st["sha1"], own_params), preview, span, "own")
                t1 = time.perf_counter()
                baked = bake(st["rgb"], st["depth"], st["pose"], keyframes, width, height, own=own)
                owners = sorted({int(o) for o in np.unique(baked.owner) if o >= 0})
                final, finish_stats = self.looks.finish_on_photo(pid, st["rgb"], baked.rgb, params)
                info = self.looks.save(
                    pid,
                    key,
                    final,
                    params,
                    st["sha1"],
                    {"width": width, "height": height, "shared": round(float(baked.shared.mean()), 3), **finish_stats},
                    APPEARANCE_VERSION,
                    time.perf_counter() - t1,
                    extra={
                        "tour": route["id"],
                        "attribution": stop["attribution"],
                        "appearance": {
                            "version": APPEARANCE_VERSION,
                            "keyframes": [stops[k]["panoId"] for k in kf_stops],
                            "owners": [stops[kf_stops[o]]["panoId"] for o in owners],
                        },
                    },
                )
            out = self.looks.read_rgb(pid, key)
            entry: dict[str, Any] = {"key": info["key"], "url": info["url"]}
            if prev is not None:
                entry.update(warp_error(prev["rgb"], prev["depth"], prev["pose"], out, st["depth"], st["pose"]))
            done[pid] = entry
            ctx.update({"stops": done, "failed": failed})
            prev = {"rgb": out, "depth": st["depth"], "pose": st["pose"]}
        errors = [e["warpError"] for e in done.values() if not math.isnan(e.get("warpError", math.nan))]
        manifest = {
            "id": vid,
            "label": label,
            "vibe": vibe,
            "consistency": "shared",
            "keyframes": [stops[k]["panoId"] for k in kf_stops],
            "stops": done,
            "meanWarpError": round(sum(errors) / len(errors), 2) if errors else None,
            "createdAt": time.time(),
        }
        self._record_look(route["id"], manifest)
        summary = {
            "routeId": route["id"],
            "lookId": vid,
            "label": label,
            "consistency": "shared",
            "keyframes": len(keyframes),
            "stops": done,
            "failed": failed,
            "meanWarpError": manifest["meanWarpError"],
            "seconds": round(time.time() - t0, 1),
        }
        eval_log = self.data_dir / "eval" / "tours.jsonl"
        eval_log.parent.mkdir(parents=True, exist_ok=True)
        with eval_log.open("a") as f:
            f.write(json.dumps({k: v for k, v in summary.items() if k != "stops"}) + "\n")
        return summary
