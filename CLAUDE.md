# CLAUDE.md: chronos-view-v2 project context

Read this first, then [HANDOFF.md](HANDOFF.md) for current status, then [PLAN.md](PLAN.md) for the roadmap.

## What this is

Chronos-View (repo: `chronos-view-v2`, the free Mapillary-based version; a separate older repo is named `Chronos-View`) is a course project: a time-travelling, weather-aware, restylable street explorer. It shows a 2D map next to our own three.js 360° panorama viewer. Users can jump between capture years at the same spot, see the real weather and sun for the capture time, apply ML relighting and art styles, and walk with smooth depth-warped transitions.

## Hard rules

- **Free only.** No paid APIs and no services that need a credit card. Imagery comes from **Mapillary** (CC-BY-SA 4.0), the map from **MapLibre + OpenFreeMap**, and weather from **Open-Meteo**. Google Maps Platform is out of scope.
- **Always show attribution** (Mapillary creator + licence, OSM/OpenFreeMap) and keep it in each pano's `meta.json`.
- **Secrets only in `.env`** (gitignored); keep `.env.example` in sync. Never hard-code tokens.
- **The frontend must never block on the backend.** Backend features fail soft (disabled with an explanation); everything else keeps working when it's offline.
- **GPU/ML work lives only in `backend/`.** Default device is Apple Silicon `mps`; code must also run on `cuda`/`cpu`.
- **Work one stage at a time** (see PLAN.md). At the end of a stage, stop, run it, write manual test steps, and wait for approval.

## Repo map (target layout; check HANDOFF.md for what exists yet)

```
frontend/            Vite + TypeScript + three.js (plain TS, no UI framework)
  vite-plugins/      dev-server pano store (data/panos read/write for Local + Export)
  src/app.ts         wires sources, viewer, map and UI
  src/timeTravel.ts  Stage 2 controller: spot history, year switch, compare, alignment
  src/depth/         DepthProvider: depth from disk (dev plugin) → backend cache → backend job
  src/map/           MapLibre map, Mapillary coverage layer
  src/viewer/        three.js pano viewer, shaders, effects
  src/sources/       PanoSource interface + MapillaryPanoSource, LocalPanoSource
  src/transitions/   Transition interface + registry (walk dropdown): depth-warp, proxy walk, crossfade
  src/weather/       Open-Meteo, suncalc, effects state
  src/ui/            panels, slider, prompt box, toasts
  src/backend/       FastAPI client (fails soft)
  src/core/          state, types, coordinate maths, errors, config
backend/             Python 3.12 + FastAPI
  api/               routes, job queue (jobs.py), cache keys, depth service
  pipeline/          depth, stylize, relight, consistency, segmentation
  eval/              metrics, eval runner, study aggregation
  scripts/           precompute_depth (demo route), later: precompute looks, video export
data/                gitignored except data/routes/
  panos/<panoId>/    equirect.jpg, meta.json, depth.png, looks/
scripts/             one-off tools (coverage spike; own package.json)
notebooks/           optional Colab notebooks
```

## Commands

> Fill these in as stages land. Keep them accurate.

```bash
# Python env (repo-root venv, Python 3.12)
source .venv/bin/activate
pip install -r backend/requirements.txt

# Frontend (reads the repo-root .env via envDir)
cd frontend && npm install && npm run dev     # http://localhost:5173
npm test                                      # Vitest (src + vite-plugins)
npm run lint && npm run typecheck             # ESLint; tsc for app and node configs
npm run build                                 # typecheck + vite build
VITE_MAPILLARY_TOKEN= npm run dev             # try the no-token state (env overrides .env)

# Backend
uvicorn backend.api.main:app --reload --port 8000   # /health, /depth, /jobs
pytest                                              # from repo root (pytest.ini -> backend/)
python -m backend.scripts.precompute_depth --demo-route   # depth for the 20 demo stops

# Coverage spike tools (Stage 0)
cd scripts && npm install && npx tsx coverage_spike.ts
.venv/bin/python scripts/spike_contact_sheet.py "Helsinki centre"
.venv/bin/python scripts/spike_timestamps.py "Helsinki centre"
```

## Conventions

- **Coordinates:** local ENU metres; yaw 0 = north, clockwise positive. Equirect column `u` maps to yaw `heading + (u − 0.5)·360°`. suncalc azimuth converts with `bearing = azimuth_deg + 180`. All of this lives in `frontend/src/core/geo.ts` (and the Python mirror `backend/pipeline/geo.py`) with unit tests. Don't re-derive it elsewhere.
- **Pano orientation:** the viewer orients each pano by Mapillary `computed_rotation` (OpenSfM world→camera axis-angle, world = ENU, camera x right / y down / z forward), falling back to a level camera at `heading`. Code: `frontend/src/viewer/viewMath.ts` (`panoRotation`, `equirectUvRot`), mirrored in GLSL in `panoShader.ts`. Viewer world frame: x east, y up, z south.
- **Year alignment:** `core/align.ts` estimates a yaw correction per capture (relative to the spot's anchor); `TimeTravel` stores it per sequence and the viewer applies it via `PanoPose.yawOffsetDeg` (`correctedPanoRotation`). Show any pano through `timeTravel.yawOffsetFor(meta)` so years stay aligned. Debug estimates are logged with `console.debug('[align]', …)`.
- **Attribution while comparing:** every pano on screen is credited (`renderAttribution(el, meta, compareMeta)`).
- **Sources:** `getMetadata()` must be fast (it gates the first image); `getLinks()` may query the neighbourhood and runs in the background. Keep Graph API bbox queries small (latency grows with result count).
- **Mapillary IDs are strings.** Vector-tile IDs come back as JS numbers and are corrupted above 2^53; use Graph API IDs for any fetch.
- **Depth maps:** `data/panos/<id>/depth.png` is 16-bit greyscale in the equirect's layout, value = distance from the camera in **centimetres**, 65000 = sky/far (`backend/pipeline/depth.py`, decoded by `frontend/src/core/depthMap.ts`). Depth is calibrated so the ground is 2.2 m below the camera (the model's own scale is ~3.5× too far on these wide views); SfM offsets are metric, so this keeps them consistent. `depth.json` holds provenance; results are reused while `modelVersion` matches.
- **Depth warp:** each pano is a sphere mesh displaced by its depth around its SfM position (`viewer/depthShader.ts`); both panos render from the moving camera into targets and are blended, down-weighting depth-edge triangles. The viewer chooses the warp once per step: `depth` needs depth for both panos, else `proxy`. Pass known depth into `transitionTo({ depth })`; don't attach it afterwards.
- **Backend jobs:** one worker thread, one model on the GPU at a time; same key while queued/running → the same job. Long work = a job reporting `ctx.progress()` and checking `ctx.cancelled()`. Tests inject fake models (`create_app(load_models=…)`), so pytest never downloads weights.
- **Timestamps:** `captured_at` is sometimes local time labelled as UTC; never trust it blindly for sun/weather (see SPIKE_RESULTS.md).
- **Errors:** use the typed errors in `frontend/src/core/errors.ts` (`MissingTokenError`, `NoImageryError`, `RateLimitError`, `BackendOfflineError`, `NetworkError`); the UI maps them to messages.
- **Extension points:** add image sources by implementing `PanoSource`, and transitions by implementing `Transition` (`frontend/src/transitions/`: a pure `frame(t) → {mix, travel, warp: 'none' | 'proxy' | 'depth'}`; the viewer animates it; list walking options in `registry.ts`). Don't special-case them in the viewer.
- **Smoothness:** never upload a large texture in one frame. `PanoViewer.updateTexture` streams anything wider than 2048 px in strips; animate with previews. Check with a frame-time measurement after changes to loading or the viewer.
- **Cache keys:** `sha1(image bytes, op, params, model version)`; results go in `data/panos/<id>/looks/`.
- **Code style:** small modules; brief comments only where something is non-obvious (maths, API quirks, licensing). TS strict mode; Python type hints.
- **Git:** small commits on `main`; tag `stage-N` when a stage is approved.

## End-of-stage ritual

1. Tick the completed tasks in PLAN.md.
2. Update HANDOFF.md: status, manual test steps, known issues, decisions, next steps.
3. Update this file's Commands/Conventions if anything changed.
4. Update README.md.
5. Commit, and tag `stage-N` after approval.
