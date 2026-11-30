# CLAUDE.md: chronos-view-v2

Read this first, then [HANDOFF.md](HANDOFF.md) (status) and [PLAN.md](PLAN.md) (roadmap). [HOW_IT_WORKS.md](HOW_IT_WORKS.md) is the plain-language feature guide for humans.

**What it is:** a course project. It is a time-travelling, weather-aware, restylable street explorer: a 2D map next to our own three.js 360° viewer. Users can switch capture years, see the real weather and sun at capture time, apply ML relighting and styles, and walk with depth-warped transitions. (`chronos-view-v2` is the free Mapillary-based version; the older repo is `Chronos-View`.)

## Hard rules

- **Free only:** Mapillary (CC-BY-SA 4.0), MapLibre + OpenFreeMap, Open-Meteo, Nominatim (≤ 1 req/s, never search-as-you-type), open models from Hugging Face. No paid APIs, no card-gated services, no Google Maps.
- **Always show attribution** (Mapillary creator + licence, OSM/OpenFreeMap), and keep it in each pano's `meta.json`.
- **Secrets only in `.env`** (gitignored); keep `.env.example` in sync.
- **The frontend never blocks on the backend:** backend features fail soft with an explanation.
- **ML/GPU code lives only in `backend/`.** It defaults to `mps` and must also run on `cuda`/`cpu`.
- **One stage at a time:** at the end of a stage, stop, write manual test steps, and wait for approval.

## Repo map

```
frontend/              Vite + TS + three.js (no UI framework)
  vite-plugins/        dev-server store for data/panos (Local, Export, depth files)
  src/app.ts           wiring; src/timeTravel.ts: years, compare, alignment
  src/{map,viewer,sources,transitions,depth,weather,ui,backend,core}/
  src/weather/         Open-Meteo, sun, capture-time check
  src/looks/           Stage 5 looks (params, LooksController); src/tour/: routes, tours, playback
backend/               Python 3.12 + FastAPI
  api/                 routes (main.py), jobs.py, cache.py, depth/looks/tour services, mapillary.py
  pipeline/            equirect, depth, stylize (SD + ControlNet, relight), consistency (warp), sun
  eval/  scripts/      timing, metrics; precompute_depth, precompute_route
data/                  gitignored except routes/*.json; panos/<id>/{equirect.jpg, meta.json, depth.png, depth.json, looks/}
scripts/               coverage spike (own package.json)
```

## Commands

```bash
source .venv/bin/activate && pip install -r backend/requirements.txt
uvicorn backend.api.main:app --reload --port 8000        # /health /depth /jobs
pytest                                                   # repo root; fake models
python -m backend.scripts.precompute_depth --demo-route
python -m backend.scripts.precompute_route demo --presets snow --size preview --stops 6

cd frontend && npm install && npm run dev                # http://localhost:5173
npm test && npm run lint && npm run typecheck && npm run build
VITE_MAPILLARY_TOKEN= npm run dev                        # no-token state

cd scripts && npx tsx coverage_spike.ts                  # Stage 0 tool
```

## Conventions

- **Coordinates:** ENU metres; yaw 0 = north, clockwise. Equirect column `u` maps to yaw `heading + (u − 0.5)·360°`. suncalc bearing = `azimuth_deg + 180`. Use `core/geo.ts` (Python mirror: `pipeline/geo.py`); don't re-derive.
- **Orientation:**
  - Panos are oriented by Mapillary `computed_rotation` (world→camera; camera x right, y down, z forward), falling back to a level camera at `heading`.
  - Code: `viewer/viewMath.ts`, mirrored in GLSL (`panoShader.ts`).
  - Viewer frame: x east, y up, z south.
- **Year alignment:** `core/align.ts` estimates a yaw offset per sequence (with the anchor's depth: after finding a per-pair depth scale, `estimateDepthScale`). Show any pano through `timeTravel.yawOffsetFor(meta)`. Compare passes `{ offset, depth, depthScale }` to `viewer.setCompare` to re-project the other year; omit them for a plain blend.
- **Attribution while comparing:** credit every pano on screen with `renderAttribution(el, meta, compareMeta)`.
- **Sources:**
  - `getMetadata()` must be fast; `getLinks()` runs in the background.
  - Keep Graph API bboxes small.
  - IDs are strings: never fetch with vector-tile IDs.
- **Timestamps:** `captured_at` may be local time labelled UTC. Sun and weather use the true instant `capturedAt + timeCorrection.hours` (per sequence; `WeatherController.correctionFor`). Local times come from the Open-Meteo zone name via `weather/timeZone.ts`, never from `utc_offset_seconds` (it ignores daylight saving).
- **Weather (Stage 3):**
  - `weather/` holds pure logic (`openMeteo`, `sun`, `wmo`, `timeCorrection`, `timeZone`); `WeatherController` wires it to `ui/weatherPanel.ts` and `viewer.setSunMarker`.
  - The capture card is data only: nothing is drawn over the plain photo. Depth weather effects (fog, wet ground, snow/rain) exist only as part of a Look (owner's request, 11-29): `looks/effects.ts` → `viewer/lookShader.ts` + `viewer/particles.ts`, faded with the look.
  - Credit Open-Meteo (CC BY 4.0) wherever weather is shown.
- **Depth maps:**
  - `depth.png` is 16-bit, in the equirect layout, distance in cm; 65000 = sky.
  - Calibrated so the ground is 2.2 m below the camera.
  - `depth.json` holds provenance; a result is reused while `modelVersion` matches.
  - Decoded in the browser by `core/depthMap.ts`.
  - `rig.png` (same job, `pipeline/rig.py`): 8-bit camera rig mask (rider, bike, car under the camera; SegFormer on a view straight down, components touching the nadir). Optional: `DepthMap.rig`, versioned in `depth.json` `rig.version`; add it to older depth with `precompute_depth --rig-only --all`.
- **Depth warp:**
  - Each pano is a displaced sphere mesh at its SfM position (`viewer/depthShader.ts`), and both render from the moving camera.
  - The warp mode is chosen once per step: `depth` needs depth for both panos, else `proxy`.
  - Walks are driven by speed (`transitions/walkMotion.ts`, `Transition.mixAt`): held keys keep cruising speed through panos and the next step inherits it. Anything on the arrival path must be ready before arrival: the next pano's image (`prepareNext`) and depth are loaded mid-step. Don't add awaits between arrival and `continuePendingStep`.
  - Crossing captures: `transitionTo({ matchColour })` grades the incoming pano to the screen (`viewer/colourMatch.ts`) and relaxes it to the true photo; walk steps only, photo→photo or look→look. Never grade years or compare. Junction links are scored by `eraPenaltyM` (`sources/links.ts`).
  - Pass known depth into `transitionTo({ depth })`. Attaching it afterwards is too late.
  - Feel (11-29): each step follows `transitions/walkPath.ts` (Hermite curve, direction continuous across steps, exact at both panos); speeds in `WALK_SPEEDS` (default walk 1.6 m/s, Shift glides); no body motion (removed 11-29, owner's request): the camera stays on the path, and the view turns with the street (`turnWithStreet`). A still pano is always seen from its centre. Motion blur is a post pass (`viewer/postShader.ts`) only while moving.
  - Rig: the depth mesh gives rig pixels (`rig.png`, else the bottom of the pano) ~0 weight so the other pano shows the street; otherwise the next pano's rider is painted on the street ahead.
  - Depth blend: mesh targets have two attachments (colour + weight, distance + angle weight; GLSL3); the composite does a soft depth test and angle weighting. Per step, `viewer/depthAgree.ts` fits only the depth *ratio* between the two panos (sA·sB = 1; fitting both drifts large). `viewer.depthTuning` switches both off for A/B checks.
  - Keep depth work off the walking path: PNGs decode in a worker (`depth/decodeAsync.ts`), textures preload via `viewer.preloadDepth`, and backend jobs wait for `depth.setWalking(false)` + 1.2 s (they share the GPU).
- **Looks (Stage 5):**
  - `pipeline/stylize.py`: SD 1.5 + ControlNet Depth, own denoising loop; `wrap_horizontally` makes every Conv2d wrap left/right (no seam). Keep it on any new model.
  - Weather is shown in two layers: an instant shader grade on the photo (`LookEffects` sat/bright/tint/sky/snow/fog/wet in `looks/effects.ts`, uniforms `uAtmo*`/`uSnow` in `viewer/lookShader.ts`, eased by `PanoViewer.stepAtmosphere`), then the ML look over it. The grade covers `(1 − k)` of what the look doesn't (no pop); with a look on screen only fog and wet ground use `k`. Wet ground and snow judge the ground by direction (depth normals are noisy); sky replacement and snow cover need depth.
  - Painterly looks (`looks/params.ts` `isArtistic`: watercolour, ukiyo-e, pixel art, oil painting, or style words in a prompt) get no photo detail (`effectiveDetail`) and switch to `standard` size in `LooksController.setVibe`. Presets may carry their own `negative` prompt. Default size is `preview`.
  - `LookParams` is the cache key and the lookup key: the sun is in the pano's **image frame** (`looks/params.ts` `sunInImage`, Python `consistency.sun_in_image`), whole degrees. Change the prompt/preset text or strengths → bump `STYLIZE_VERSION` (now `looks-v2`).
  - Looks live in `data/panos/<id>/looks/` with `index.json`; the frontend finds them by params (dev store first, then backend). Every look `.json` keeps the source pano and attribution.
  - The viewer draws a look **over** the photo (`viewer.setLook`, `transitionTo({ look })`, `lookShader.ts`); never put a look in the photo texture. Strength, photo detail and effects are viewer state (`LookBlend`), not `LookParams`.
  - Weather presets use `scope: 'regions'` (per-pixel strength from depth normals and sky + ControlNet Canny); `looks/params.ts` `lookScope` mirrors `stylize.default_scope`. `scope` is left out of `to_dict` when unset so older cache keys hold.
  - Shader samplers use derivatives: branch only on uniforms (`uHasLook*`, `uHasDepth*`); per-pixel values go in as weights.
- **Tours (Stage 6):**
  - Routes in `data/routes/<id>.json` (stops with poses + attribution, and a `looks` manifest: stop → look key). The frontend shows tour looks through the manifest (`TourController.resolveLook`), not by recomputing params.
  - Poses: ENU position + world→camera rotation (`consistency.world_to_cam`, mirror of `panoRotation`). Warp backward through both depth maps; `warp_error` is the consistency metric (log runs to `data/eval/tours.jsonl`).
  - Tour jobs publish finished stops with `ctx.update()`; scripts pass `save=False` so trying a prefix never rewrites a route.
- **Backend jobs:**
  - One worker thread; the same key while active returns the same job.
  - Long work reports `ctx.progress()` and checks `ctx.cancelled()`.
  - Tests inject fake models (`create_app(load_models=…)`).
- **Extension points:**
  - Add a source by implementing `PanoSource`.
  - Add a transition with `Transition.frame(t) → {mix, travel, warp: 'none'|'proxy'|'depth'}` and list it in `transitions/registry.ts`.
  - Never special-case sources or transitions in the viewer.
- **UI:**
  - The panorama fills the window; everything else floats over it on glass panels (`.glass`). Keep the regions: top bar + capture card top left (`hud--left`), mini-map top right, activity pill bottom left, credits bottom right. The years (chips + Compare) are a row in the capture card; the compare bar (slider, Blend/Wipe, ×) shows at the bottom centre only while comparing (owner, 11-29: a permanent years bar cluttered the screen).
  - Top bar: logo, Looks, Tour, Export, ⚙ (it must fit on one line at 390 px). The ⚙ menu, Looks and Tour open as cards in the left column, one at a time; the capture card steps aside while one is open. The column's height is set by `ui/layout.ts` so it stops above the compare bar, activity pill and credits, and scrolls inside.
  - Less-used settings go in a fold (`<details class="fold">`): Looks → Options, ⚙ → Walking options / Keyboard shortcuts. Show controls only when they apply (tour controls need a route; help text only when something is missing).
  - Keep the screen calm: show at-a-glance facts only; put the rest behind the card's **Details** dropdown (`CapturePanel` sections) or the ⚙ menu (`Toolbar`). New settings go in the menu, not as new top-bar buttons.
  - Report any work the user waits for (> 250 ms: loads, depth, weather, alignment, looks, tours) with `activity.set(id, label, progress?, cancel?)` / `end(id)` or `activity.track(id, label, promise)`. Use unique ids per run so an aborted run only clears its own entry. Pass `cancel` for work the user may stop (looks, tours): clicking the pill lists all tasks with Cancel buttons.
  - Panels in the left column stack and never overlap; they share the column width. Corners stay small (`--radius` 8px, `--radius-sm` 5px; no pills).
  - Glass stays nearly opaque (`--glass` 0.9, plain blur, no saturate): see-through panels over the WebGL canvas change tint with the scene and flicker.
  - Colours and sizes come from the CSS variables in `style.css` (amber `--accent` = the sun and active state, violet `--compare` = the compared year, green only for map coverage). Icons are inline SVGs in `ui/icons.ts`.
  - Credits stay visible at every size (CC-BY-SA). Check new UI at 1440×860 and 390×800, and that walking still holds 60 fps.
- **Errors:** use the typed errors in `core/errors.ts`; the UI maps them to messages.
- **Smoothness:** never upload a large texture in one frame (`updateTexture` streams in strips). Measure frame times after viewer or loading changes. The viewer lowers its pixel ratio while animating if frames exceed 24 ms (`adaptResolution`, floor 0.75) and restores it after 90 fast frames; `viewer.frameMs` is the smoothed frame time.
- **Checking visuals:** headless system Chrome works (`playwright-core` installed in a scratch folder, `--use-angle=metal`; open `#src=mapillary&pano=<id>`, click the Looks button, then a chip). Read screenshots rather than guessing at shaders.
- **Cache keys:** `sha1(image bytes, op, params, model version)`. Looks go in `data/panos/<id>/looks/`.
- **Style:** small modules; comments only for maths, API quirks and licensing; TS strict; Python type hints.

## End-of-stage ritual

1. Tick the tasks in PLAN.md.
2. Update HANDOFF.md: status, test steps, known issues, decisions, next steps.
3. Update this file if commands or conventions changed, and update README.md.
4. Update [HOW_IT_WORKS.md](HOW_IT_WORKS.md) for any new or changed feature. It is for humans: keep it brief, simple and free of code details.
5. Commit in small pieces on `main`; tag `stage-N` after approval.
