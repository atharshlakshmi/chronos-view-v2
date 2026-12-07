"""FastAPI app. Run: uvicorn backend.api.main:app --reload --port 8000

Routes
  GET  /health                     device, models, job counts
  POST /depth                      form: panoId, image? (JPEG/PNG equirect), force?
                                   200 {status: "done", depth} when cached, else
                                   202 {status, job} (poll /jobs/{id})
  GET  /depth/{panoId}             cached depth info (404 if none)
  GET  /panos/{panoId}/depth.png   16-bit depth PNG (centimetres); ?optional=1 -> 204 if none
  GET  /panos/{panoId}/rig.png     camera rig mask (8-bit, 255 = rig); ?optional=1 -> 204 if none
  GET  /panos/{panoId}/nadir.png   the street under the rider (RGBA, rows from nadir.V0 down);
                                   ?optional=1 -> 204 if none
  POST /nadir                      form: at, neighbours (JSON placements): make nadir.png from
                                   the neighbours' photos; 409 without depth for the pano
  GET  /looks/presets              preset ids and labels
  POST /looks                      form: panoId, params (JSON), image?, force?, at?, reference?
                                   200 {status: "done", look} when cached, else 202 {status, job};
                                   params.engine "hosted": 503 without Cloudflare keys, 429 when
                                   today's free quota is used up. at + reference (JSON placements
                                   {panoId, lat, lng, heading, rotation, key}): made with that
                                   styled neighbour's look as the reference (api/neighbours.py)
  POST /looks/borrow               form: at, params, sources (JSON list of placements with key),
                                   image?: a look baked from styled neighbours (no model call);
                                   409 when they can't make it
  GET  /looks/{panoId}             looks made for this pano (current model)
  GET  /panos/{panoId}/looks/{key}.jpg   a look image
  GET  /routes                     saved routes (data/routes/*.json)
  GET  /routes/{id}                one route with its looks manifest
  PUT  /routes/{id}                save a route {name, stops}
  POST /tours                      {route, vibe, consistency}: 202 {job}; partial results
                                   (finished stops) appear in the job's result while it runs
  GET  /jobs                       recent jobs
  GET  /jobs/{id}                  status + progress
  GET  /jobs/{id}/result           result once done (409 before)
  POST /jobs/{id}/cancel           cooperative cancel
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Annotated, Any

import json

import torch
from fastapi import Body, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response

from backend.api.cache import valid_pano_id
from backend.api.config import Settings, load_settings
from backend.api.calibration import SfmCalibrator
from backend.api.depth_service import BadImage, DepthService, Models
from backend.api.jobs import Job, JobQueue
from backend.api.looks_service import LooksService
from backend.api.neighbours import NeighbourLooks, NotEnough, Placed
from backend.api.tour_service import BadTour, TourService
from backend.eval.timing import TimingSink
from backend.pipeline.depth import DEPTH_PIPELINE_VERSION
from backend.pipeline.device import available_devices, select_device
from backend.pipeline import lama
from backend.pipeline.hosted import EditModel, MissingCredentials, QuotaExceeded
from backend.pipeline.stylize import BadParams, LookParams, Stylizer

MAX_UPLOAD = 60 * 1024 * 1024


async def _read(image: UploadFile | None) -> bytes | None:
    if image is None:
        return None
    data = await image.read(MAX_UPLOAD + 1)
    if len(data) > MAX_UPLOAD:
        raise HTTPException(413, "Image too large")
    return data


def _hf_models(settings: Settings, device: torch.device) -> Callable[[], Models]:
    def load() -> Models:
        from backend.pipeline.depth import HfDepthModel, HfSkySegmenter

        return HfDepthModel(settings.depth_model, device), HfSkySegmenter(settings.sky_model, device)

    return load


def _hf_stylizer(settings: Settings, device: torch.device) -> Callable[[], Stylizer]:
    def load() -> Stylizer:
        from backend.pipeline.stylize import DiffusersStylizer

        return DiffusersStylizer(
            device, settings.style_model, settings.style_controlnet, settings.style_edges_controlnet
        )

    return load


def create_app(
    settings: Settings | None = None,
    load_models: Callable[[], Models] | None = None,
    load_stylizer: Callable[[], Stylizer] | None = None,
    load_editor: Callable[[], EditModel] | None = None,
) -> FastAPI:
    settings = settings or load_settings()
    device = select_device(settings.device_pref)
    jobs = JobQueue()
    model_version = f"{DEPTH_PIPELINE_VERSION}|{settings.depth_model}|{settings.sky_model}"
    depth = DepthService(
        settings.data_dir,
        jobs,
        load_models or _hf_models(settings, device),
        model_version,
        TimingSink(settings.data_dir / "eval" / "timings.jsonl", device.type),
        calibrator=None if load_models else SfmCalibrator(settings.data_dir),
    )

    looks = LooksService(
        settings.data_dir,
        jobs,
        depth,
        load_stylizer or _hf_stylizer(settings, device),
        f"{settings.style_model}|{settings.style_controlnet}",
        depth.timings,
        load_editor=load_editor,
        hosted_model=settings.looks_model,
    )

    tours = TourService(settings.data_dir, jobs, looks)
    # LaMa for the street under the rider (Stage 4c); tests with injected models use Telea.
    neighbours = NeighbourLooks(looks, jobs, None if load_models else lambda: lama.load(device))

    app = FastAPI(title="Chronos-View backend", version="0.6.0")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.state.jobs = jobs
    app.state.depth = depth
    app.state.looks = looks
    app.state.tours = tours

    def check_id(pano_id: str) -> str:
        if not valid_pano_id(pano_id):
            raise HTTPException(400, "Bad pano id")
        return pano_id

    def get_job(job_id: str) -> Job:
        job = jobs.get(job_id)
        if job is None:
            raise HTTPException(404, "No such job")
        return job

    @app.get("/health")
    def health() -> dict[str, Any]:
        return {
            "status": "ok",
            "device": device.type,
            "preferred_device": settings.device_pref,
            "available_devices": available_devices(),
            "torch": torch.__version__,
            "features": {
                "depth": True,
                "looks": True,
                "tours": True,
                # Stage 5b: new looks need the hosted model's keys in .env.
                "hostedLooks": looks.hosted_available(),
            },
            "quota": {"neurons": round(looks.ledger.spent()), "daily": looks.ledger.daily},
            "models": {
                "depth": settings.depth_model,
                "sky": settings.sky_model,
                "style": f"{settings.style_model}+{settings.style_controlnet}",
                "loaded": depth.models_loaded,
                "styleLoaded": looks.model_loaded,
            },
            "jobs": jobs.counts(),
        }

    @app.post("/depth")
    async def request_depth(
        pano_id: Annotated[str, Form(alias="panoId")],
        image: Annotated[UploadFile | None, File()] = None,
        force: Annotated[bool, Form()] = False,
    ) -> JSONResponse:
        check_id(pano_id)
        data = None
        if image is not None:
            data = await image.read(MAX_UPLOAD + 1)
            if len(data) > MAX_UPLOAD:
                raise HTTPException(413, "Image too large")
        try:
            job, info = depth.request(pano_id, data, force=force)
        except BadImage as err:
            raise HTTPException(422, str(err)) from err
        except FileNotFoundError as err:
            raise HTTPException(404, str(err)) from err
        if job is None:
            return JSONResponse({"status": "done", "depth": info})
        return JSONResponse({"status": job.status, "job": job.to_dict()}, status_code=202)

    @app.get("/depth/{pano_id}")
    def depth_info(pano_id: str) -> dict[str, Any]:
        info = depth.info(check_id(pano_id))
        if info is None:
            raise HTTPException(404, "No depth for this pano yet")
        return info

    @app.get("/panos/{pano_id}/depth.png", response_model=None)
    def depth_png(pano_id: str, optional: bool = False) -> FileResponse | Response:
        png, _ = depth.paths(check_id(pano_id))
        if depth.info(pano_id) is None:
            if optional:  # a probe: don't make the browser log a failed request
                return Response(status_code=204)
            raise HTTPException(404, "No depth for this pano yet")
        return FileResponse(png, media_type="image/png", headers={"Cache-Control": "no-cache"})

    @app.get("/panos/{pano_id}/rig.png", response_model=None)
    def rig_png(pano_id: str, optional: bool = False) -> FileResponse | Response:
        png = depth.rig_path(check_id(pano_id))
        if not png.exists():
            if optional:
                return Response(status_code=204)
            raise HTTPException(404, "No rig mask for this pano yet")
        return FileResponse(png, media_type="image/png", headers={"Cache-Control": "no-cache"})

    @app.get("/panos/{pano_id}/nadir.png", response_model=None)
    def nadir_png(pano_id: str, optional: bool = False) -> FileResponse | Response:
        png = looks.nadir_path(check_id(pano_id))
        info = neighbours.nadir_info(pano_id)
        if info is None or info.get("rejected"):
            if optional:
                return Response(status_code=204)
            raise HTTPException(404, "No nadir patch for this pano yet")
        return FileResponse(png, media_type="image/png", headers={"Cache-Control": "no-cache"})

    @app.post("/nadir")
    async def make_nadir(at: Annotated[str, Form()], neighbours_: Annotated[str, Form(alias="neighbours")] = "[]") -> JSONResponse:
        try:
            place = Placed.from_dict(json.loads(at))
            raw = json.loads(neighbours_)
            if not isinstance(raw, list):
                raise BadParams("neighbours must be a list")
            near = [Placed.from_dict(n) for n in raw[:8]]
        except (BadParams, json.JSONDecodeError) as err:
            raise HTTPException(422, f"Bad params: {err}") from err
        check_id(place.pano_id)
        try:
            job, info = neighbours.clean_nadir(place, near)
        except NotEnough as err:
            raise HTTPException(409, str(err)) from err
        if job is None:
            return JSONResponse({"status": "done", "nadir": info})
        return JSONResponse({"status": job.status, "job": job.to_dict()}, status_code=202)

    @app.get("/looks/presets")
    def look_presets() -> list[dict[str, Any]]:
        return looks.presets()

    @app.post("/looks")
    async def request_look(
        pano_id: Annotated[str, Form(alias="panoId")],
        params: Annotated[str, Form()],
        image: Annotated[UploadFile | None, File()] = None,
        force: Annotated[bool, Form()] = False,
        at: Annotated[str | None, Form()] = None,
        reference: Annotated[str | None, Form()] = None,
    ) -> JSONResponse:
        check_id(pano_id)
        try:
            look_params = LookParams.from_dict(json.loads(params))
            place = Placed.from_dict(json.loads(at)) if at and reference else None
            ref = Placed.from_dict(json.loads(reference), need_key=True) if at and reference else None
        except (BadParams, json.JSONDecodeError) as err:
            raise HTTPException(422, f"Bad params: {err}") from err
        data = await _read(image)
        try:
            if place is not None and ref is not None and not force:
                if place.pano_id != pano_id:
                    raise HTTPException(422, "at.panoId must be the pano")
                if data is None:
                    # The reference path needs the photo (the plain path may answer from cache).
                    hit = looks.find(pano_id, look_params)
                    if hit is not None:
                        return JSONResponse({"status": "done", "look": hit})
                    raise FileNotFoundError("Upload the image")
                job, info = neighbours.make_with_reference(place, look_params, ref, data)
            else:
                job, info = looks.request(pano_id, data, look_params, force=force)
        except BadImage as err:
            raise HTTPException(422, str(err)) from err
        except FileNotFoundError as err:
            raise HTTPException(404, str(err)) from err
        except MissingCredentials as err:
            raise HTTPException(503, str(err)) from err
        except QuotaExceeded as err:
            raise HTTPException(429, str(err)) from err
        if job is None:
            return JSONResponse({"status": "done", "look": info})
        return JSONResponse({"status": job.status, "job": job.to_dict()}, status_code=202)

    @app.post("/looks/borrow")
    async def borrow_look(
        at: Annotated[str, Form()],
        params: Annotated[str, Form()],
        sources: Annotated[str, Form()],
        image: Annotated[UploadFile | None, File()] = None,
    ) -> JSONResponse:
        try:
            place = Placed.from_dict(json.loads(at))
            look_params = LookParams.from_dict(json.loads(params))
            raw = json.loads(sources)
            if not isinstance(raw, list):
                raise BadParams("sources must be a list")
            srcs = [Placed.from_dict(s, need_key=True) for s in raw]
        except (BadParams, json.JSONDecodeError) as err:
            raise HTTPException(422, f"Bad params: {err}") from err
        check_id(place.pano_id)
        try:
            job, info = neighbours.borrow(place, look_params, srcs, await _read(image))
        except NotEnough as err:
            raise HTTPException(409, str(err)) from err
        except BadParams as err:
            raise HTTPException(422, str(err)) from err
        if job is None:
            return JSONResponse({"status": "done", "look": info})
        return JSONResponse({"status": job.status, "job": job.to_dict()}, status_code=202)

    @app.get("/looks/{pano_id}")
    def list_looks(pano_id: str) -> dict[str, Any]:
        return {"panoId": pano_id, "looks": looks.list(check_id(pano_id))}

    @app.get("/panos/{pano_id}/looks/{key}.jpg")
    def look_image(pano_id: str, key: str) -> FileResponse:
        try:
            path = looks.path(check_id(pano_id), key)
        except ValueError as err:
            raise HTTPException(400, str(err)) from err
        if not path.exists():
            raise HTTPException(404, "No such look")
        return FileResponse(path, media_type="image/jpeg")

    @app.get("/routes")
    def list_routes() -> list[dict[str, Any]]:
        return tours.routes()

    @app.get("/routes/{route_id}")
    def get_route(route_id: str) -> dict[str, Any]:
        try:
            route = tours.route(route_id)
        except BadTour as err:
            raise HTTPException(400, str(err)) from err
        if route is None:
            raise HTTPException(404, "No such route")
        return route

    @app.put("/routes/{route_id}")
    def put_route(route_id: str, body: Annotated[dict[str, Any], Body()]) -> dict[str, Any]:
        try:
            return tours.save_route({**body, "id": route_id})
        except BadTour as err:
            raise HTTPException(422, str(err)) from err

    @app.post("/tours", status_code=202)
    def start_tour(body: Annotated[dict[str, Any], Body()]) -> dict[str, Any]:
        try:
            job = tours.request(body)
        except BadTour as err:
            raise HTTPException(422, str(err)) from err
        return {"status": job.status, "job": job.to_dict()}

    @app.get("/jobs")
    def list_jobs() -> list[dict[str, Any]]:
        return [j.to_dict() for j in jobs.list()]

    @app.get("/jobs/{job_id}")
    def job_status(job_id: str) -> dict[str, Any]:
        return get_job(job_id).to_dict()

    @app.get("/jobs/{job_id}/result")
    def job_result(job_id: str) -> dict[str, Any]:
        job = get_job(job_id)
        if job.status != "done":
            raise HTTPException(409, f"Job is {job.status}")
        return job.result or {}

    @app.post("/jobs/{job_id}/cancel")
    def cancel_job(job_id: str) -> dict[str, Any]:
        get_job(job_id)
        return jobs.cancel(job_id).to_dict()  # type: ignore[union-attr]

    return app


app = create_app()
