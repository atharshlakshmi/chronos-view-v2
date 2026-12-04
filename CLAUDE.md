# CLAUDE.md: chronos-view-v2

Read this first, then [HANDOFF.md](HANDOFF.md) (status, tests, issues) and [PLAN.md](PLAN.md) (roadmap). [HOW_IT_WORKS.md](HOW_IT_WORKS.md) is the plain-language guide for humans; [README.md](README.md) is setup.

**What it is:** a course project: a time-travelling, weather-aware, restylable street explorer. A 2D map sits next to our own three.js 360° viewer; users walk with depth-warped transitions, switch capture years, see the weather and sun at capture time, and apply AI looks. (The older repo is `Chronos-View`.)

## Hard rules

- **Free only:** Mapillary (CC-BY-SA 4.0), MapLibre + OpenFreeMap, Open-Meteo, Nominatim (≤ 1 req/s, never search-as-you-type), open models from Hugging Face, Cloudflare Workers AI free tier for looks (backend only, inside the daily quota). No paid APIs, no card-gated services, no Google Maps.
- **Always show attribution** (Mapillary creator + licence, OSM/OpenFreeMap, Open-Meteo) and keep it in each pano's `meta.json` and each look's `.json`.
- **Secrets only in `.env`** (gitignored); keep `.env.example` in sync.
- **The frontend never blocks on the backend:** backend features fail soft with an explanation.
- **ML/GPU code lives only in `backend/`.** Default `mps`; must also run on `cuda`/`cpu`.
- **One stage at a time:** at the end of a stage, stop, write manual test steps, and wait for approval.
- **Two sessions may share this folder** (one per stage, both on `main`): stage and commit only your own files by path (never `git add -A`, `commit -a`, stash, reset or checkout of others' files), and tell the other session before editing its files or restarting the shared backend on :8000.

## Repo map

```
frontend/              Vite + TS + three.js (no UI framework)
  vite-plugins/        dev-server store for data/panos (Local, Export, depth and look files)
  src/app.ts           wiring; src/timeTravel.ts: years, compare, alignment
  src/{map,viewer,sources,transitions,depth,weather,looks,tour,ui,backend,core}/
backend/               Python 3.12 + FastAPI
  api/                 routes (main.py), jobs, cache, depth/looks/tour services, neighbours (walking looks), calibration, mapillary
  pipeline/            equirect, depth, rig, calibrate + sfm (depth fitted to Mapillary's reconstruction),
                       hosted (Workers AI looks), stylize (local SD fallback), consistency (warps), appearance (shared looks), sun
  eval/  scripts/      timing, walk_consistency; precompute_depth, precompute_route, calibrate_depth, spikes
data/                  gitignored except routes/*.json; panos/<id>/{equirect.jpg, meta.json, depth*.png, depth.json, rig.png, nadir.png/json, looks/}
scripts/               coverage spike (own package.json)
```

## Commands

```bash
source .venv/bin/activate && pip install -r backend/requirements.txt
uvicorn backend.api.main:app --reload --port 8000        # /health /depth /looks /tours /jobs
pytest                                                   # repo root; fake models, no network
python -m backend.scripts.precompute_depth --demo-route  # also: --calibrate --all, --rig-only --all
python -m backend.eval.walk_consistency --frames 6       # mid-step doubling on the demo route
python -m backend.eval.walk_consistency --looks snow --kind any   # look change per step (demo stops 0-9)
python -m backend.scripts.spike_hosted_looks             # needs CLOUDFLARE_* in .env

cd frontend && npm install && npm run dev                # http://localhost:5173
npm test && npm run lint && npm run typecheck && npm run build
VITE_MAPILLARY_TOKEN= npm run dev                        # no-token state
# http://localhost:5173/?debug: frame time + pixel ratio overlay (dynamic resolution)
.venv/bin/python scripts/visual_check.py <pano> --preset snow --out /tmp/check  # headless screenshots (never clicks Make)
```

## Conventions

**Geometry**
- Coordinates: ENU metres; yaw 0 = north, clockwise. Equirect column `u` ↔ yaw `heading + (u − 0.5)·360°`. suncalc bearing = `azimuth_deg + 180`. Use `core/geo.ts` (Python mirror `pipeline/geo.py`); don't re-derive.
- Orientation: panos use Mapillary `computed_rotation` (world→camera; camera x right, y down, z forward), else a level camera at `heading`. Code in `viewer/viewMath.ts`, mirrored in GLSL (`panoShader.ts`) and Python (`consistency.world_to_cam`). Viewer frame: x east, y up, z south.
- Our poses are the shots of Mapillary's `sfm_cluster` reconstruction (same rotation, centres within ~0.1 m); cameras sit at z = 0.

**Sources and data**
- `getMetadata()` must be fast; `getLinks()` runs in the background. Keep Graph API bboxes small. IDs are strings: never fetch with vector-tile IDs.
- Timestamps: `captured_at` may be local time labelled UTC. Sun and weather use `capturedAt + timeCorrection.hours` (per sequence, `WeatherController.correctionFor`). Local times come from the Open-Meteo zone name (`weather/timeZone.ts`), never `utc_offset_seconds`.
- Weather: `weather/` is pure logic; `WeatherController` wires it to `ui/weatherPanel.ts` and `viewer.setSunMarker`. The capture card is data only: nothing is drawn over the plain photo. Credit Open-Meteo (CC BY 4.0) wherever weather shows.
- Year alignment: `core/align.ts` estimates a yaw offset per sequence (with a per-pair depth scale, `estimateDepthScale`). Show any pano through `timeTravel.yawOffsetFor(meta)`; Compare passes `{ offset, depth, depthScale }` to `viewer.setCompare` (omit for a plain blend). Credit every pano on screen with `renderAttribution(el, meta, compareMeta)`.
- Cache keys: `sha1(image bytes, op, params, model version)`.

**Depth**
- `depth.png`: 16-bit equirect, distance in cm, 65000 = sky; decoded by `core/depthMap.ts`. Ground calibrated to 2.2 m below the camera, then fitted to the `sfm_cluster` 3D points (`pipeline/calibrate.py` via `api/calibration.py`; fails soft). The model's output stays in `depth_raw.png`; `depth.json` holds provenance, `calibration` (fit or skip reason) and `rig`; a result is reused while `modelVersion` matches.
- `rig.png`: 8-bit camera-rig mask (rider/bike/car under the camera; SegFormer looking straight down, components touching the nadir), made by the depth job.
- `nadir.png` (12-01): the street under the rider, RGBA rows from `nadir.V0` (0.55) down, 2048 wide (`pipeline/nadir.py`, `POST /nadir`, `NeighbourLooks.clean_nadir`): the rider's area gets the ground plane at the camera's measured height, the neighbours' photos (≤ 12 m, with depth) are carried onto it where nothing nearer blocked them (never their own rider), colour-matched by a smooth local gain on the ground around the rider; what none saw is inpainted. The app asks ~1.2 s after arriving (this pano and the two nearest links; `depth/nadirPatches.ts`), the viewer lays it over the photo (`viewer.setNadir`, `lookShader.ts` `photoAt`; the old blur without one; off with ⚙ hide rider), and the backend uses the cleaned photo for every new look and tour (`LooksService.without_rider`). Change it → bump `NADIR_VERSION`.

**Walking (depth warp)**
- Each pano is a displaced sphere mesh at its pose (`viewer/depthShader.ts`); both render from the moving camera. Warp mode is chosen once per step: `depth` needs depth for both panos, else `proxy`. Pass known depth into `transitionTo({ depth })`; attaching it later is too late.
- Motion is speed-driven (`transitions/walkMotion.ts`, `walkPath.ts` Hermite curves, `WALK_SPEEDS`); held keys cruise through panos. The next pano's image (`prepareNext`) and depth load mid-step: no awaits between arrival and `continuePendingStep`. No body motion; the view turns with the street (`turnWithStreet`). A still pano is seen from its centre. Motion blur is a post pass (`postShader.ts`) only while moving.
- Blend: two-attachment mesh targets, soft depth test, angle weights, rig pixels ~0 weight; `viewer/depthAgree.ts` fits only the A/B depth ratio. `viewer.depthTuning` switches these off for A/B checks.
- Looks while walking (12-01): look → look steps carry the previous pano's look onto the next pano's surfaces it saw (`viewer/carryShader.ts`, B's depth mesh), and it fades into the own look over `CARRY_FADE_MS` after arrival (main shader; chained steps keep fading on A's mesh). `viewer.carryLooks` for A/B. Falling particles live in absolute world space (`particles.ts` `uOrigin`), since the viewer re-centres on each pano.
- Crossing captures: `transitionTo({ matchColour })` grades the incoming pano to the screen (`viewer/colourMatch.ts`); walk steps only, photo→photo or look→look, never years/compare. Junction links are scored by `eraPenaltyM` (`sources/links.ts`).
- Keep depth work off the walking path: worker decode (`depth/decodeAsync.ts`), `viewer.preloadDepth`, backend jobs wait for `depth.setWalking(false)` + 1.2 s.

**Looks**
- The app asks for `LookParams.engine = "hosted"`: `pipeline/hosted.py` (FLUX.2 [klein] on Workers AI; input under 512 px; a second call rolled by half fixes the seam). Ten presets (5b's three plus seven back on 12-01: sunlight, autumn, film-noir, watercolour, oil-painting, ukiyo-e, pixel-art; ids shared by `LOOK_PRESETS`, `stylize.PRESETS`, `hosted.PROMPTS`) or a typed prompt (`hosted.prompt_for` wraps it to keep the street; tours take presets only). Change a prompt in `hosted.PROMPTS` or the wrapper → bump `HOSTED_VERSION` (adding a preset needs no bump). Painterly looks (`looks/params.ts` `isArtistic`) get Photo detail 0 (`effectiveDetail`) and no viewer effects; typed looks get no viewer fog or wet ground (the model paints them), only particles and glow. Stay inside the quota (`QuotaLedger`, `data/eval/quota.json`).
- `pipeline/stylize.py` is the local fallback (params without `engine`): SD 1.5 + ControlNet, own loop; keep `wrap_horizontally` on any model. Prompt/preset text change → bump `STYLIZE_VERSION`.
- `LookParams` is the cache and lookup key; the sun is in the pano's image frame (`looks/params.ts` `sunInImage` ↔ `consistency.sun_in_image`), whole degrees. Fields left unset stay out of `to_dict` so older keys hold.
- Looks live in `data/panos/<id>/looks/` with `index.json` (dev store first, then backend). A look is a **finished picture**, shown whole by default (`viewer.setLook`, `lookShader.ts`); **Strength** and **Photo detail** in Looks → Options (removed 12-01, back 12-01 on the owner's request; `LookBlend`, saved as `chronos.lookBlend.v3`) blend it with the photo. **Hosted Snow is put on the photo itself** in the backend (`pipeline/snow.py` via `LooksService.finish_on_photo`, at the photo's resolution up to 4096 px): the photo's own pixels toned to the look's overcast light, the model's snow only where it painted snow, the sky from the look; holes the model leaves beside objects on the ground (its bollard drawn off and too big) are filled with its nearby snow where the photo looks like the street (`fill_holes`). Shared tours finish the baked stop, not their keyframes (`finish=False`). Change the composite → bump `SNOW_VERSION` and `HOSTED_VERSION`/`APPEARANCE_VERSION`. Weather effects (fog, falling snow or rain, glow) and the instant grade (Stage 5c: `uAtmo*`, the preset's colour, brightness and sky on the plain photo while a look is made or when none can be) are viewer state, on only while a preset is picked and shown (not with Photo/`B`) (`looks/effects.ts` → `lookShader.ts`, `particles.ts`). Redo Snow finishes without the model: `python -m backend.scripts.refinish_snow`.
- Neighbour looks (12-01, `api/neighbours.py`): **borrowed** (`POST /looks/borrow`, `appearance.bake` from styled neighbours ≤ 30 m, no model call, `consistency: "borrowed"`, Snow keeps their finished snow via `snow_on_photo(trusted=…)`) and **with a reference** (`POST /looks` + `at`/`reference`, `consistency: "neighbour"`, anchor = the reference key; its sky is kept). The frontend shows a look made for the pano first, then a tour's, then a borrowed one (`params.ts` `lookRank`), borrows after arrival (`LooksController.onArrive`), and needs `nearby` metadata from app.ts. Change the bake or finish → bump `BORROW_VERSION`.
- Shader samplers use derivatives: branch only on uniforms; per-pixel values go in as weights.

**Tours**
- Routes in `data/routes/<id>.json`: stops (poses, attribution) and a `looks` manifest (stop → look key). The frontend shows tour looks through the manifest (`TourController.resolveLook`).
- Consistency `shared` (default): `TourService.run_shared` makes keyframe looks (every 4th stop + the last), each shown the street's look so far as a reference image, then bakes every stop (`pipeline/appearance.py`): each surface takes the closest keyframe's look (sky from the first; keyframe rigs never carried), except where the keyframe saw it from > ~2× farther than the stop, where the stop's own look (made with the shared view as reference) shows. Baked looks are normal look files; bump `APPEARANCE_VERSION` when the bake changes. Older layers (`warp`, `warp+colour`) apply to local looks only.
- `warp_error` (mean |RGB| where two stops see the same surface) is the consistency metric; runs log to `data/eval/tours.jsonl`. Tour jobs publish stops with `ctx.update()`; scripts pass `save=False`.

**Backend jobs**
- One worker thread; the same key while active returns the same job. Long work reports `ctx.progress()` and checks `ctx.cancelled()`. Tests inject fakes (`create_app(load_models=…, load_editor=…)`); with injected models there is no calibrator (no network).

**Extension points**
- New source: implement `PanoSource`. New transition: `Transition.frame(t) → {mix, travel, warp}` listed in `transitions/registry.ts`. Never special-case sources or transitions in the viewer.

**UI**
- The panorama fills the window; everything floats on glass panels (`.glass`, `--glass` 0.9, plain blur: see-through panels over WebGL flicker). Regions: top bar + capture card top left, mini-map top right, activity pill bottom left, credits bottom right, compare bar bottom centre only while comparing. Years are chips in the capture card.
- Top bar: logo, Looks, Tour, Export, ⚙ (one line at 390 px). ⚙, Looks and Tour open as cards in the left column, one at a time (the capture card steps aside); `ui/layout.ts` stops the column above bottom elements. New settings go in ⚙ or a fold (`<details class="fold">`), not new top-bar buttons; show controls only when they apply.
- Report any wait > 250 ms with `activity.set/end/track` (unique ids per run; `cancel` for looks and tours).
- Small corners (`--radius` 8px, `--radius-sm` 5px), colours from `style.css` variables (amber `--accent` = sun/active, violet `--compare`, green only for coverage), icons in `ui/icons.ts`. Credits visible at every size. Check new UI at 1440×860 and 390×800, and that walking holds 60 fps.
- Errors: typed errors in `core/errors.ts`, mapped to messages by the UI. Never upload a large texture in one frame (`updateTexture` streams strips).

**Style:** small modules; comments only for maths, API quirks and licensing; TS strict; Python type hints.

## End-of-stage ritual

1. Tick the tasks in PLAN.md and add the stage's result.
2. Update HANDOFF.md: status, test steps, known issues, decisions, next steps.
3. Update this file if commands or conventions changed, and README.md if setup changed.
4. Update HOW_IT_WORKS.md for new or changed features (brief, plain, no code).
5. Commit in small pieces on `main`; tag `stage-N` after approval.
