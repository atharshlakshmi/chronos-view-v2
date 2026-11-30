# chronos-view-v2: Implementation Plan

> **Status:** Stages 0–4 approved (`stage-0`…`stage-4`; 4 ran before 3). Stages 5, 6, 6b and 6c done, awaiting approval. City: Helsinki Market Square ([SPIKE_RESULTS.md](SPIKE_RESULTS.md)).
> We build one stage at a time. At the end of each stage we stop, run it, test it by hand, and wait for a go-ahead. Live status and the decisions log are in [HANDOFF.md](HANDOFF.md); stable project context is in [CLAUDE.md](CLAUDE.md).

## Contents

1. [Goal and end result](#1-goal-and-end-result)
2. [Ground rules](#2-ground-rules)
3. [Architecture](#3-architecture)
4. [Roadmap](#4-roadmap)
   - [Stage 0: Scaffold and coverage spike](#stage-0-scaffold-and-coverage-spike-s)
   - [Stage 1: Street View foundation](#stage-1-street-view-foundation-l)
   - [Stage 2: Time travel](#stage-2-time-travel-m)
   - [Stage 3: Weather and sun at capture time](#stage-3-weather-and-sun-at-capture-time-m)
   - [Stage 4: Backend, depth, smooth walking](#stage-4-backend-depth-smooth-walking-l)
   - [Stage 5: Vibes (ML relighting and stylization)](#stage-5-vibes-ml-relighting-and-stylization-l)
   - [Stage 6: Tour mode and consistency](#stage-6-tour-mode-and-consistency-l)
   - [Stage 6b: Realism pass](#stage-6b-realism-pass-m)
   - [Stage 6c: Look quality and speed pass](#stage-6c-look-quality-and-speed-pass-m)
   - [Stage 7: Change highlighting](#stage-7-change-highlighting-m)
   - [Stage 8: Evaluation and user study](#stage-8-evaluation-and-user-study-m)
   - [Stage 9: Extras](#stage-9-extras)
5. [Minimum viable demo](#5-minimum-viable-demo)
6. [Risks and open questions](#6-risks-and-open-questions)

---

## 1. Goal and end result

A web app with a **2D map beside our own three.js 360° viewer**. Users can go anywhere Mapillary has 360° imagery and:

- **walk** between panoramas with smooth, depth-warped transitions;
- **time-travel** between capture years at the same spot (switch, blend, wipe) and see **what changed**;
- see the **real weather and sun** at the capture time;
- **reimagine** a place with a preset or free-text "vibe" (snowy, rainy night, watercolour…), preview it on one pano, compare before/after, then **generate a whole short tour** and walk it with stable looks.

Everything still works without the backend except the ML features, which are disabled with an explanation.

**VibeWalk coverage.** The VibeWalk proposal maps onto this plan as follows:

| VibeWalk feature | Stage |
|---|---|
| Worldwide exploration with place search | 1 (click anywhere) + 6 (search) |
| Custom vibes: presets + prompts | 5 (ML) |
| Preview mode (one pano) | 5 |
| Tour mode (user-picked route, generated and cached up front) | 6 |
| Interactive navigation + intermediate views | 4 (depth-warp), 6 (multi-view geometry), 9 (splats) |
| Before/after comparison | 5 |
| Depth + local 3D geometry, cached, on demand | 4, 6 |
| Geometry-guided diffusion (ControlNet) | 5 |
| Multi-view consistency | 6 |
| React + three.js | **Not adopted:** plain TS + three.js (decided Stage 0; Stages 0–4 are built on it) |

---

## 2. Ground rules

### 2.1 Free only, no card needed

| Need | Choice | Notes |
|---|---|---|
| 360° imagery | **Mapillary API v4** (Graph API + vector tiles) | Free token. CC-BY-SA 4.0: ML derivatives allowed with attribution |
| Map | **MapLibre GL JS + OpenFreeMap** | No key. OSM attribution |
| Place search | **Nominatim** (OSM) | No key; ≤1 req/s, debounce, generic User-Agent |
| Historical weather | **Open-Meteo archive** | Non-commercial, no key |
| Sun position | `suncalc` | Local maths |
| ML models | Depth Anything V2, SegFormer, SD 1.5, ControlNet, IC-Light, IP-Adapter, Mask2Former, OpenCLIP, FILM | Open weights |
| Compute | **Apple Silicon via PyTorch MPS** (M3 Pro 36 GB, teammate's M5) | Colab/Kaggle free GPUs optional for big batches |
| Extras | Ollama (local LLM), CC0 audio, GitHub Pages (study) | |

Google Street View is out of scope (needs billing); a `PanoSource` can add it later. No ethics approval is needed for the user study.

### 2.2 Hand-off workflow

Single track (no frontend/backend split), but every stage must be hand-off-able:

- **`CLAUDE.md`**: stable context (repo map, commands, conventions). **`HANDOFF.md`**: living status, test steps, known issues, decisions. **`PLAN.md`**: this roadmap. **`README.md`**: setup and run.
- **End-of-stage ritual** (part of every stage's "done when"): tick checkboxes here, update `HANDOFF.md`, `CLAUDE.md` and `README.md` as needed, commit, tag `stage-N` after approval.
- Git: small commits on `main`; tags give known-good states (`git checkout stage-2`).
- Python 3.12 venv at repo root `.venv`; Node 22 for the frontend.

---

## 3. Architecture

### 3.1 Components

**Frontend** (`frontend/`, Vite + TypeScript + three.js, no UI framework)

| Module | Responsibility |
|---|---|
| `map/` | MapLibre map, coverage layer, marker + heading cone, multi-year highlights, route line, place search |
| `viewer/` | Equirect sphere viewer, drag/zoom, nav arrows, shaders (year blend, wipe, depth, weather, change outlines) |
| `sources/` | `PanoSource` interface; `MapillaryPanoSource`, `LocalPanoSource`; `history.ts` |
| `transitions/` | `Transition` interface + registry; crossfade, walk, year switch, depth-warp |
| `depth/` | `DepthProvider`: depth from disk or backend |
| `weather/` | Open-Meteo client, suncalc wrapper, capture-time check |
| `tour/` | Route picking, tour generation jobs, tour playback |
| `ui/` | Info panel, attribution, timeline, prompt box, job chip, toasts |
| `backend/` | Typed FastAPI client; health, jobs; fails soft |
| `core/` | State, types, geo maths, alignment, depth maps, typed errors, config |

**Backend** (`backend/`, Python 3.12 + FastAPI; `mps` by default, also `cuda`/`cpu`)

| Module | Responsibility |
|---|---|
| `api/` | Routes, CORS, single-worker job queue with progress, content-addressed disk cache |
| `pipeline/` | Equirect utils, depth, local geometry, stylize, relight, consistency, segmentation/change |
| `eval/` | Timing, warp error, CLIP score, eval runner, study aggregation |
| `scripts/` | Precompute depth / a route, render a fly-through |

`notebooks/` holds an optional Colab backend (cloudflared tunnel).

**Data** (`data/`, gitignored except `routes/`)

```
data/
  panos/<panoId>/
    equirect.jpg  meta.json  depth.png  depth.json  rig.png   # rig.png: camera rig mask
    looks/<cacheKey>.jpg        # relit/stylized results
  routes/<routeId>.json         # ordered pano IDs (+ year); demo.json is the Helsinki route
  geometry/<routeId>/           # fused local geometry for a route (Stage 6)
  eval/                         # results.csv, results.md, timings.jsonl
  study/                        # pairs and ratings
```

### 3.2 Data flow

```mermaid
flowchart LR
  subgraph Browser["Frontend (Vite + TS + three.js)"]
    MAP[map/ MapLibre + search] -->|lat,lng| SRC
    SRC[sources/ PanoSource] -->|equirect + metadata| VIEW[viewer/ three.js]
    SRC -->|captures by year| UI[ui/ timeline, info, prompt]
    UI --> VIEW
    WX[weather/ Open-Meteo + suncalc] --> UI
    WX -->|sun marker| VIEW
    TR[transitions/] --> VIEW
    TOUR[tour/] --> BC
    BC[backend/ client] --> VIEW
  end

  subgraph Free["Free external services"]
    MPL[Mapillary Graph API + tiles]
    OFM[OpenFreeMap tiles]
    NOM[Nominatim]
    OM[Open-Meteo archive]
  end

  subgraph BE["Backend (FastAPI, MPS)"]
    API[api/ routes + jobs + cache] --> PIPE[pipeline/ depth, geometry, diffusion, segmentation]
    EVAL[eval/] --> PIPE
  end

  PANOS[(data/ panos, routes, geometry)]

  MAP <--> OFM
  MAP <--> MPL
  MAP <--> NOM
  SRC <--> MPL
  SRC <-->|Vite dev plugin| PANOS
  WX <--> OM
  BC <-->|HTTP| API
  API <--> PANOS
```

### 3.3 Key interfaces

Real definitions: [`sources/PanoSource.ts`](frontend/src/sources/PanoSource.ts), [`transitions/Transition.ts`](frontend/src/transitions/Transition.ts), [`core/errors.ts`](frontend/src/core/errors.ts).

- **`PanoSource`**: `findNearest`, `getMetadata` (fast; gates the first image), `getLinks` (background neighbourhood query), `getEquirect` (preview then full, abortable), optional `getHistory`.
- **`PanoMetadata`**: id, source, lat/lng, heading, exact `capturedAt`, links, attribution (`© <creator> / Mapillary, CC-BY-SA 4.0`), optional SfM pose.
- **`Transition`**: pure `frame(t) → { mix, travel, warp: 'none' | 'proxy' | 'depth' }` plus `durationMs(distance)`; the viewer animates it and downgrades `depth` to `proxy` when a pano has no depth. Walking options are listed in `transitions/registry.ts`.
- **Typed errors**: `MissingTokenError`, `NoImageryError`, `RateLimitError`, `BackendOfflineError`, `NetworkError`.

### 3.4 How Mapillary is used

- **Nearest pano:** Graph API `/images?bbox=…&is_pano=true&fields=…` (geometry, computed pose, `captured_at`, sequence, thumbs, creator), closest by haversine. Keep bboxes small.
- **Image:** `thumb_2048_url` preview, then `thumb_original_url`. No tile stitching.
- **Links:** sequence prev/next plus nearest pano per direction sector (≈20 m) from other sequences.
- **Time travel:** nearby panos from other sequences with a different capture year.
- **SfM poses** (`computed_*`): orientation, year alignment, depth-warp, geometry fusion.
- **Licence:** creator + CC-BY-SA on screen and in `meta.json`; derived looks inherit CC-BY-SA. Faces and plates are already blurred.

Coordinate, orientation, timestamp and cache-key conventions are in [CLAUDE.md](CLAUDE.md#conventions).

---

## 4. Roadmap

| # | Stage | Size | Backend | Status |
|---|---|---|---|---|
| 0 | Scaffold and coverage spike | S | no | ✅ approved |
| 1 | Street View foundation | L | no | ✅ approved |
| 2 | Time travel | M | no | ✅ approved |
| 3 | Weather and sun at capture time | M | no | ✅ approved |
| 4 | Backend, depth, smooth walking | L | yes | ✅ approved |
| 5 | Vibes: ML relighting and stylization (preview mode) | L | yes | done, awaiting approval |
| 6 | Tour mode and consistency | L | yes | done, awaiting approval |
| 6b | Realism pass: walking feel, weather looks, calmer UI | M | yes | done, awaiting approval |
| 6c | Look quality and speed: instant shader weather, painterly styles, adaptive resolution | M | yes | done, awaiting approval |
| 7 | Change highlighting | M | yes | |
| 8 | Evaluation and user study | M | yes | |
| 9 | Extras | M–L each | mixed | |

**Ordering notes**
- Stage 0 picks the city by measured coverage, since everything depends on it.
- Stages 1–3 are frontend-only, giving an early demo.
- **Stage 4 ran before Stage 3** (decided 2026-11-22): they are independent and Stage 5 needs both.
- Evaluation is threaded: timing from Stage 4, warp error in Stage 6, final tables and study in Stage 8.
- Generation takes minutes per pano on the M3 Pro, so tours are **generated ahead of walking** and live prompts run in the background.

---

### Stage 0: Scaffold and coverage spike (S)

**Goal:** A runnable empty project with handoff docs, and a city plus demo route chosen from measured multi-year 360° coverage.

- [x] `git init`, `.gitignore`, `.venv`, `CLAUDE.md`, `HANDOFF.md`
- [x] `.env.example` (`VITE_MAPILLARY_TOKEN`, `VITE_BACKEND_URL`, `VITE_START_LAT/LNG`; `CHRONOS_DATA_DIR`, `CHRONOS_DEVICE`, `CORS_ORIGINS`)
- [x] Vite + TS + three.js skeleton, ESLint/Prettier, Vitest
- [x] FastAPI `/health`, `requirements.txt`, pytest, MPS check
- [x] Coverage spike (`scripts/coverage_spike.ts`, z14 vector tiles): panos and sequences per year, multi-year ≈10 m cells, best 15–25-pano route candidates
- [x] Visual check of ~5 panos per finalist; heading convention verified
- [x] `SPIKE_RESULTS.md`, city + route chosen, README v0

**Done when:** `npm run dev` shows the two-pane page; `/health` reports `mps`; `SPIKE_RESULTS.md` ranks cities and names a route with ≥2 years at some stops.

---

### Stage 1: Street View foundation (L)

**Goal:** Click the map, see the nearest 360° pano in our viewer, walk between panos, export them.

- [x] `map/`: MapLibre at the configured start, coverage layer, click-to-load, marker + heading cone, attribution
- [x] `viewer/`: inverted-sphere equirect, drag-to-look, FOV zoom 30–100°, `ShaderMaterial` with A/B/mix from day one
- [x] Nav arrows from derived links
- [x] `MapillaryPanoSource`: nearest search, metadata, preview-then-full with `AbortSignal`, links, caches, rate-limit backoff
- [x] `LocalPanoSource` via a Vite dev plugin, plus a source switcher
- [x] Info panel and always-visible attribution bar
- [x] Export `equirect.jpg` + `meta.json` to `data/panos/<id>/` (download fallback)
- [x] Error states: no token, no panos nearby, rate limit, network
- [x] Unit tests: haversine, ENU, heading/yaw, link builder

**Done when:** clicking a covered street loads a preview in ~2 s then sharpens; arrows walk along sequences and across junctions; exported panos reload offline in Local mode; no token shows setup steps.
**Fallback:** bad stitches or non-360° uploads are filtered by 2:1 aspect; the demo route is hand-picked.

---

### Stage 2: Time travel (M)

**Goal:** At one spot, list capture years, switch between them, and blend with a slider.

- [x] `sources/history.ts`: panos within ~10–15 m from other sequences, closest per year
- [x] Year selector (available years only; "one capture here" state); map highlights multi-year spots
- [x] Alignment: SfM rotation, then yaw refinement by circular cross-correlation of horizon-band gradients
- [x] Scrub slider (aligned blend) and wipe mode
- [x] Info panel and attribution show both captures while blending

**Done when:** at a multi-year spot, ≥2 years are listed, switching keeps the view direction, and buildings align within a few degrees.
**Fallback:** ghosting from position offsets is hidden by the wipe. Since Stage 4, Compare also re-projects the other year through depth (per-pair scale), which removes most facade ghosting.

---

### Stage 3: Weather and sun at capture time (M)

**Goal:** Show the real weather and sun at the capture time, with no backend. *(Cheap shader effects and the "what if" Creative tab were built, then dropped on 2026-11-24 at the owner's request; Stage 5 covers changing the look.)*

- [x] `weather/openMeteo.ts`: cached archive client (temperature, precipitation, cloud, weather code, wind) at the capture hour. *Visibility isn't in the archive; the forecast API fills in recent days; cached in localStorage*
- [x] `weather/sun.ts`: sun position at capture time in pano yaw/elevation; sunrise, sunset, golden hour
- [x] **Weather & sun at capture** panel (read-only, source cited): weather, local time, sun position, sunrise/sunset
- [x] Sun marker in the viewer (HTML overlay, `viewer/sunMarker.ts`)
- [x] *Added:* per-sequence capture-time check (`weather/timeCorrection.ts`): tests "as recorded" vs "local time labelled UTC" against the clipped sun in the photo; manual override in the panel; Export saves `timeCorrection` in `meta.json`

**Done when:** the panel shows the real weather for the capture hour; the sun marker matches the visible sun or shadows on 3 panos; no backend needed.
**Fallback:** timezone errors in `captured_at` are caught by a shadow check and fixed with a per-pano hour correction in `meta.json`.

---

### Stage 4: Backend, depth, smooth walking (L)

**Goal:** Run the backend on the Mac, compute panoramic depth, and replace hard jumps with depth-warped transitions.

**Backend**
- [x] Routes: `/health`, `/depth` (multipart; the image upload is part of the request), `/jobs` (status/progress/cancel; jobs are created by op routes such as `/depth`), `/jobs/{id}/result`, `/panos/{id}/depth.png`. *`/looks/{cacheKey}` moved to Stage 5*
- [x] Single-worker job queue (one model on the GPU at a time) + content-addressed cache keys (recorded in `depth.json`)
- [x] **Panoramic depth:** Depth Anything V2 Metric Outdoor (Base; Large via env) on 8 horizontal views + up/down; per-view **log-scale** alignment on overlaps (shift was unstable); blended to a 16-bit equirect PNG. *Added: SegFormer sky mask (the model gives sky mid-range depth) and ground-plane calibration to a 2.2 m camera height (raw scale was ~3.5× too far)*
- [x] Timing decorator → `data/eval/timings.jsonl`
- [x] Device order `mps` → `cuda` → `cpu`; MPS quirks documented (`PYTORCH_ENABLE_MPS_FALLBACK=1`)
- [x] *Added:* `backend/scripts/precompute_depth.py` (demo route / ID list, resumable)
- [ ] Optional `notebooks/colab_backend.ipynb` *(not needed yet: depth is ~3–4 s per pano on the M3 Pro; revisit for Stage 5/6 batches)*

**Frontend**
- [x] `backend/client.ts` (`BackendClient`) + `depth/DepthProvider.ts`: health polling, online/offline badge, jobs
- [x] Transition registry + dropdown
- [x] Crossfade (380 ms) and proxy-scene `walk` transitions *(done in Stage 1)*
- [x] **Depth-warp:** depth-displaced sphere meshes in shared ENU from SfM poses; camera moves A→B; distance-weighted crossfade; stretched triangles at depth edges down-weighted; falls back to the proxy warp when a pano has no depth. Year switches also use it when both years have depth
- [x] Depth debug view (`V` / toolbar) and a depth status line in the info panel; depth already on disk is served by the dev plugin, so it works with the backend offline
- [ ] Optional browser depth (transformers.js + WebGPU) *(skipped: depth on disk is served by the dev plugin without the backend, which covers the offline demo)*

**Done when:** `/depth` gives a seam-free depth map (debug view); crossfade and depth-warp are selectable and depth-warp shows real parallax; killing the backend falls back gracefully.
**Fallback:** pose errors are reduced with a small depth-alignment refinement, or the warp is shortened.

---

### Stage 5: Vibes: ML relighting and stylization (L)

**Goal:** **Preview mode:** turn one pano plus a vibe (preset or free-text prompt, optional sun direction) into a reimagined pano that keeps the real architecture, in the background with progress.

- [x] **Equirect strategy:** diffusion directly on the equirect (1536×768; 1024×512 "Quick") with horizontal circular padding in UNet, ControlNet and VAE convs (seamless wrap; measured edge difference ≈ neighbouring-column difference). *Not done:* the low-strength pole pass (poles are fine at these strengths; revisit if they smear)
- [x] **Stylization:** SD 1.5 img2img + ControlNet Depth, fixed seed, own denoising loop (`pipeline/stylize.py`). Presets: sunlight, snow, rainy night, autumn, watercolour, ukiyo-e, pixel art, film noir, oil painting, cyberpunk night. SDXL not evaluated
- [x] **Sun-aware relighting:** shading map `max(0, n·s)` from depth normals + sun direction, composited into the init image (warm/bright lit faces, cool/dark others, a sky glow at the sun) then diffusion: the plan's fallback, chosen up front because IC-Light needs a different base model and is tuned for portraits. Sky gets no shading. *Not done:* ray-marched shadows
- [x] Op params: prompt, preset, seed, strength, steps, size, sun `{azimuth, elevation}` in the pano's image frame (the frontend converts from the world)
- [x] Backend: `POST /looks`, `GET /looks/{panoId}`, `GET /panos/{id}/looks/{key}.jpg`, `GET /looks/presets`; looks cached in `data/panos/<id>/looks/` with `index.json` (also served by the Vite store, so stored looks work offline)
- [x] Frontend: Looks card (presets, prompt, light, quality), progress in the activity pill (step N/M, time left), **Photo/Look toggle** (`B`), "sun at capture time", instant cache hits, stored looks shown while walking
- [x] MPS: fp16 UNet/ControlNet/text encoder, fp32 VAE, attention slicing

**Done when:** a preset on a demo pano finishes on the M3 Pro (target ≲3 min at 1536×768; actual time recorded) with no seam behind the camera; two sun azimuths give opposite shading matching the sun marker; the UI stays interactive; offline backend disables the prompt panel with an explanation.
*Result (2026-11-24):* 65 s at 1536×768 (25 steps × 0.6 strength), 26 s at 1024×512, plus ~6 s model load once; no seam; sun at ±90° lights opposite facades; offline, the card says new looks need the backend while stored looks still show.
**Fallback:** if IC-Light is weak on streets, use depth-ControlNet img2img with the shading map composited into the init image. If too slow, preview at 1024×512.

---

### Stage 6: Tour mode and consistency (L)

**Goal:** Let users **find any place, pick a short route, generate a vibe for the whole route up front**, then walk it with stable looks and smooth in-between views. The Helsinki demo route ships precomputed so the demo is instant and offline.

**Find and pick**
- [x] **Place search** (`map/search.ts`): Nominatim with caching and ≤1 request/s; search on Enter only (Nominatim's policy forbids search-as-you-type, so no debounce); flies the map there, expands it and loads the nearest pano
- [x] **Route picker** (`tour/`): **Follow street** steps along links in the view direction; **Record my walk** adds each pano you walk to; cap 25; route line and stop count on the map; saved as `data/routes/<routeId>.json`. *Not done:* click waypoints on the map

**Generate**
- [x] **Tour job:** `POST /tours` with route + vibe runs fetch (stored equirect, else Mapillary 2048 px with the `.env` token) → depth (`DepthService`) → look per stop, in walking order; finished stops are published while it runs (stop colours on the route line); resumable; cancellable
- [x] Walking is allowed as soon as the first panos are ready; unfinished stops show the photo (the card says "N/M stops ready" instead of a per-pano badge)
- [ ] **Local geometry:** *not done* (the plan's fallback: per-pano depth with SfM positions)

**Consistency layers** (each measured)
1. [x] Fixed seed + same prompt + depth ControlNet (baseline)
2. [ ] Key-pano style anchor via IP-Adapter: *not done* (another ~2.5 GB of weights; warp-and-refine already beats the baseline)
3. [x] **Warp-and-refine:** backward-warp the previous stop's look through both depth maps and SfM poses (`pipeline/consistency.py`); differential img2img: covered areas at strength 0.38, disoccluded areas at the preset's strength
4. [x] Colour lock: LAB statistics matched to the first stop (optional; measured no gain on top of 3)

**Walk**
- [ ] Depth-warp transitions use the route geometry: *not done* (needs local geometry); walking uses Stage 4's per-pano depth warp
- [x] Tour playback: Prev/Next, Play (autoplay), Photo/Look toggle on every stop

**Demo and tooling**
- [x] `data/routes/demo.json` (the 20 Helsinki stops, with poses and attribution; `precompute_route --make-demo`)
- [x] `backend/scripts/precompute_route.py`: route × presets × layer; resumable; `--shard i/n`; `--stops N` to try a prefix
- [x] Warp-error metric: mean |RGB| difference over pixels both stops see (`warp_error`), per stop pair in the route manifest and per run in `data/eval/tours.jsonl`
- [x] Demo-route mode: stored route looks load from local files (Vite store) with no backend; custom prompts run live when the backend is up

**Done when:** a user searches a new city, picks a ~10-pano route, generates a vibe, and walks it; the walk shows clearly less flicker than the baseline and warp error for layers 2–4 is below it; the Helsinki route with all presets runs with no backend.
*Result (2026-11-24):* first 6 demo stops, Snow, 1024×512: warp error baseline 18.3, warp-and-refine 14.3 (−22%), + colour lock 14.8; ~25 s per stop. Snow (smooth) is precomputed for all 20 stops at 1536×768 (mean warp error 12.3; 34 min with the GPU shared, ~65 s per stop alone); the other presets are a `precompute_route --presets all` run away (shardable). A 3-stop route built and generated from the app (Follow street, Autumn, Quick) finished in 3.3 min (warp error 11.9).
**Fallback:** start with 4 presets × 20 panos and shard across the two Macs. If geometry fusion is unreliable, fall back to per-pano depth.

---

### Stage 6c: Look quality and speed pass (M)

**Goal:** (11-29, owner's report: effects wonky, slow and cheap) weather and styles that look good, appear fast and keep walking at 60 fps. Checked by rendering the demo pano in headless Chrome (system Chrome driven by `playwright-core` from a scratch folder, not a project dependency) and reading screenshots.

- [x] **Weather without waiting:** an instant shader grade on the plain photo (`uAtmo*` in `viewer/lookShader.ts`): per-preset saturation, brightness and tint, sky replaced by an overcast or night tone where depth says sky, patchy snow on the ground, fog, wet ground. The ML look fades in over it; the grade fades out underneath. Data in `looks/effects.ts` (`LookEffects`)
- [x] Depth-free fallback: haze towards the horizon and a darker ground when a pano has no depth (fog and wet ground used to do nothing there)
- [x] Fixes found by looking: blocky puddles (depth normals are noisy: ground judged by direction, mostly-up normal), vertical sky stripes (no per-column fog colour on the sky), rain streaks thinner than a pixel (kept ≥ 1.5 px), night too bright, more and larger snowflakes
- [x] **Painterly styles:** strength 0.8–0.88, ControlNet scale 0.6–0.7, own prompts and negative prompts (`Preset.negative`); `STYLIZE_VERSION` looks-v2. The viewer puts no photo detail over them (`isArtistic`, `effectiveDetail`) and they switch to the larger size
- [x] **Speed:** looks default to Quick (1024×512); the style model loads at backend start (`LooksService.warm`, `CHRONOS_WARM_STYLE=0` to skip); dynamic resolution in the viewer (`adaptResolution`: pixel ratio 2 → 0.75 in steps while frames take > 24 ms, back after 90 fast frames)
- [x] Walked in headless Chrome: 60 fps with the shader weather and with a cached ML Snow look
- [ ] Not yet checked by eye: Ukiyo-e, Pixel art, Film noir, Cyberpunk, Sunlight and prompt-made effects; a fresh Quick look's timing; walking through rain
- [ ] Ideas not built: on-screen frame-time overlay (`viewer.frameMs` exists), time-of-day slider, tile-based upscaling for sharper painterly looks, IP-Adapter reference images

---

### Stage 6b: Realism pass (M)

**Goal:** the owner's two complaints from 11-28: walking should feel like walking in the real world, and weather looks should read as an effect on the real street, not a replaced panorama. The ideas came from an 11-28 brainstorm (IMPROVEMENTS.md, deleted on 11-29 once built; its three unbuilt stretch ideas moved to Stage 9).

**Walking**
- [x] Smooth path: each step is a Hermite curve that starts along the previous step's direction (`transitions/walkPath.ts`); the end direction overshoots the chord by half the deviation, so zig-zagging panos straighten out instead of snaking
- [x] Walking pace: `WALK_SPEEDS` walk 1.6 / brisk 3.2 / glide 6.5 m/s (⚙ → Speed; Shift + ↑ glides)
- [x] ~~Body motion (bob, sway, roll)~~: built, then removed on 11-29 at the owner's request. Kept: the view turns with the path when it looks within 65° of the way ahead (⚙ → Turn with the street)
- [x] Motion blur: radial blur from the focus of expansion, by speed, as a post pass only while moving (`viewer/postShader.ts`)
- [x] Depth blend: two-attachment mesh targets (colour + weight, distance + angle weight), soft depth test and angle weights in the composite
- [x] Neighbour depth agreement (`viewer/depthAgree.ts`): per step, the depth *ratio* between the two panos (sA·sB = 1)
- [x] Camera rig: nadir blurred when standing, down-weighted mid-step so the other pano covers the ground (⚙ → Hide camera rig)
- [x] Rider mask (11-29, owner's report "the movement shows the helmet"): `rig.png` per pano from SegFormer looking straight down (`pipeline/rig.py`, written by the depth job; `precompute_depth --rig-only --all` for stored depth); the depth blend gives the rider ~0 weight, so the other pano's street replaces the next pano's rider painted on the street ahead
- [x] Smooth light between captures (done 11-28, before this list)
- [ ] Pose refinement, free walking and Gaussian splatting: *not done*, moved to Stage 9 (stretch)

**Weather looks**
- [x] Looks drawn over the photo (`viewer.setLook`, `viewer/lookShader.ts`): **Strength** and **Photo detail** sliders (the look's low frequencies × the photo's detail ratio), photo kept underneath and sharpened to full resolution
- [x] Reveal: a new look grows in over 2.4 s, up-facing surfaces first; Photo/Look fades
- [x] Weather presets made per region (`scope: "regions"`): strength map from depth normals and the sky (`region_strengths`, up-facing found from the ground, so tilted captures work) via differential diffusion; combined with tour warp-and-refine
- [x] ControlNet Canny with Depth for weather presets (loaded on first use; falls back to depth only)
- [x] Depth effects with a look (`looks/effects.ts`): fog by distance towards the look's horizon colour, wet ground with puddle reflections and rain ripples, 3D snow or rain particles occluded by depth (switch: **Weather effects** in the Looks card); prompts get effects from their words
- [x] Older full-repaint looks stand in until the weather version is made ("Make the weather version")

**Calmer UI** (11-29, owner: "make the UI less complicated"; the left column overlapped the years bar)
- [x] One card at a time: the capture card steps aside while Looks, Tour or ⚙ is open (CSS `:has`)
- [x] Fold-outs for less-used settings: Looks → **Options** (light, strength, photo detail, effects, quality); ⚙ → **Walking options** and **Keyboard shortcuts**; backend hint only when offline
- [x] Tour card shows the look, consistency and playback controls only once a route is open; shorter help text
- [x] The left column stops above the years bar, the activity pill and the credits where they share its width (`ui/layout.ts`), and scrolls inside
- [x] Years moved into the capture card as chips + Compare (none shown with one capture); the bottom bar is only the compare controls, shown while comparing, with × (owner: the years bar cluttered the screen)

**Done when:** holding ↑ on the demo street walks at a walking pace along a smooth path at 60 fps; Snow made in the app keeps the street's buildings and signs, with snow on the ground; fog, snow and rain appear over looks only.
*UI result (2026-11-29):* at 390×800 with Compare on and Looks → Options open, the column ends at 641 px and the bar starts at 651 px (before: the cards covered the years bar). After moving the years into the card, the bottom of the screen is empty except the credits until Compare is on; all 7 years at Market Square fit in the card on two lines at 1440 px and three at 390 px.
*Result (2026-11-29):* headless Chrome on the M3 Pro (Metal): 8 s held walk on the demo street, depth warp on every step, 919 frames, median and p95 16.7 ms, none over 33 ms; idle with rain effects 16.7 ms p95. Real models, demo stop 3, Snow at 1024×512: the whole-picture look turns the market into a snow hill and rebuilds the facades; the regions look keeps the buildings, lamp post, signs and people with snow on the ground (mean strength 0.55; seam diff 2.87 vs adjacent 3.01). A/B frames of the old and new depth blend on the demo street look about the same (remaining doubles are people who moved between captures); the depth ratio fit makes small corrections there (0.96 / 1.04 on two of four steps, 1 on the rest).

---

### Stage 7: Change highlighting (M)

**Goal:** Outline what changed between two years at the same spot.

- [ ] Mask2Former (Mapillary Vistas) on perspective views merged to equirect: building, vegetation, lane-marking/bike-lane classes
- [ ] Year alignment: Stage 2 yaw refinement + depth reprojection *(Compare already re-projects with a per-pair depth scale, done 2026-11-23 after Stage 4; reuse it for the change masks)*
- [ ] Per-class XOR, morphology, area filter; ignore transient classes (cars, people, sky); labelled change polygons
- [ ] Optional SAM 2 outline refinement
- [ ] "Show changes" toggle: coloured contours, labels, legend
- [ ] Cached per (panoA, panoB); precomputed for demo spots

**Done when:** a real change at a multi-year spot is outlined and labelled; parked cars and people are not flagged.
**Fallback:** for parallax and seasonal false positives, raise thresholds and report at class/region level.

---

### Stage 8: Evaluation and user study (M)

**Goal:** One command produces the report numbers; a simple page collects ratings.

- [ ] `backend/eval/run_eval.py --route data/routes/demo.json`:
  - **Temporal consistency:** masked L1 + LPIPS warp error between neighbours per layer (plus the original-image floor)
  - **Prompt adherence:** CLIP score on perspective crops vs prompt (plus original baseline); zero-shot preset accuracy
  - **Speed:** per-step timings (mean/median/p95) per machine, including full tour generation time
- [ ] Outputs `data/eval/results.csv` and `results.md`
- [ ] **User study** (`frontend/study.html`): randomized before/after and A/B pairs, 1–5 ratings + forced choice; anonymous; POST to backend or download JSON; static build on GitHub Pages; aggregation to CSV
- [ ] README: how to run eval and the study

**Done when:** one command regenerates the tables; a teammate finishes the study in under 5 min and their ratings appear in the CSV.

---

### Stage 9: Extras

In priority order:

1. **Fly-through video (M):** route × year × weather × vibe, rendered offline with depth-warp, FILM interpolation, ffmpeg MP4.
2. **Ambient audio (S):** CC0 loops crossfaded by weather and time of day.
3. **Narrated tour (M):** Ollama writes short building notes (cached in `data/routes/notes.json`, labelled "AI-generated, may be inaccurate"); optional browser speech.
4. **Pose refinement (M):** match SuperPoint/LightGlue features (open models) between neighbouring panos to refine the relative pose and depth scale, so facades stop drifting a little between steps. Store the result next to `depth.json`. *(From the 11-28 brainstorm.)*
5. **Free walking (L):** move continuously with WASD along a corridor of the street, rendering from the nearest 2–3 panos instead of stepping pano to pano. Builds on the 6b depth blend. *(From the 11-28 brainstorm.)*
6. **3D Gaussian splatting (L):** 10–20 panos → perspective splits → COLMAP seeded with Mapillary poses (or the Stage 6 geometry) → gsplat/OpenSplat on the Mac; free-walk mode in three.js.

---

## 5. Minimum viable demo

**Essential:** Stages 0–4 (map, viewer, walking, time travel, weather, depth-warp); Stage 5 presets with preview and before/after (SDEdit relighting is acceptable); Stage 6 reduced (place search, route picker + tour job, seed lock, IP-Adapter, colour lock, precomputed Helsinki route); Stage 8 eval tables.

**Stretch, in order:** IC-Light relighting → warp-and-refine → route geometry fusion → change highlighting → user study → fly-through → audio → narrated tour → Gaussian splatting.

**No-backend fallback:** Stages 0–4 with precomputed depth on disk, plus the precomputed Helsinki tour, still give a time-travelling, weather-aware explorer with depth-warped walking and preset vibes.

---

## 6. Risks and open questions

Stage-specific fallbacks are listed with each stage. Cross-cutting risks:

| Risk | Mitigation |
|---|---|
| Sparse multi-year 360° coverage | City chosen by measurement; separate multi-year spots if needed |
| Sparse coverage in user-searched places | Show coverage after search; route picker only snaps to existing panos; clear "no imagery" state |
| MPS gaps (unsupported ops, fp16 VAE) | `PYTORCH_ENABLE_MPS_FALLBACK=1`, fp32 VAE, Colab fallback |
| Diffusion speed on Mac | Tours generated up front and walkable progressively; route cap; precompute + sharding for the demo; low-res previews |
| Nominatim usage policy | Debounce, cache, ≤1 req/s, generic User-Agent |
| CC-BY-SA share-alike | Attribution in UI, `meta.json`, report; derived looks inherit the licence |

**Open questions** (non-blocking)
1. **Deadline** for demo and report: sets how far down the stretch list we go.
2. **Route cap** for user tours (~10 vs ~25 panos), to be set once Stage 5 timings are known.
