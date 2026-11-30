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

from backend.api import mapillary
from backend.api.cache import pano_dir, sha1_bytes, valid_pano_id, write_json_atomic
from backend.api.depth_service import decode_equirect
from backend.api.jobs import Job, JobContext, JobQueue
from backend.api.looks_service import LooksService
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
                rgb = decode_equirect(image)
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
