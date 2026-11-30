# chronos-view-v2: Implementation Plan

> **Status:** Stages 0–6b approved (`stage-0`…`stage-6b`; 4 ran before 3). **Stage 6c (one shared street) is in progress**, Part A (shared geometry) first; Stage 5b (hosted looks) comes before 6c Part B, which is planned on top of it. City: Helsinki Market Square ([SPIKE_RESULTS.md](SPIKE_RESULTS.md)).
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
   - [Stage 5b: Hosted looks, three presets](#stage-5b-hosted-looks-three-presets-m)
   - [Stage 6: Tour mode and consistency](#stage-6-tour-mode-and-consistency-l)
   - [Stage 6b: Realism pass](#stage-6b-realism-pass-m)
   - [Stage 6c: One shared street](#stage-6c-one-shared-street-xl)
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
- **reimagine** a place with one of three looks (**Snow, Rainy night, Cyberpunk night**), preview it on one pano, compare before/after, then **generate a whole short tour** and walk it with stable looks.

Everything still works without the backend except the ML features, which are disabled with an explanation.

**VibeWalk coverage.** The VibeWalk proposal maps onto this plan as follows:

| VibeWalk feature | Stage |
|---|---|
| Worldwide exploration with place search | 1 (click anywhere) + 6 (search) |
| Custom vibes: presets + prompts | 5 (ML); cut to 3 presets, no free-text prompts, in 5b |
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
| ML models | Depth Anything V2, SegFormer, Mask2Former, OpenCLIP, FILM (local); SD 1.5 + ControlNet kept only as the offline looks fallback | Open weights |
| Looks generation | **Cloudflare Workers AI** free tier (FLUX.2 [klein] image editing; 4B by default) | Free daily quota (10,000 Neurons/day), no card. Called only from the backend; token in `.env`. Chosen 11-29 (Stage 5b) |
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
  geometry/<segmentId>/         # fused street mesh for 8–12 consecutive panos: mesh.glb, segment.json (Stage 6c)
    looks/<lookKey>/            # appearance map: keyframe looks, owners.bin, sky dome, manifest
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
| 5 | Vibes: ML relighting and stylization (preview mode) | L | yes | ✅ approved |
| 5b | Hosted looks, three presets (Snow, Rainy night, Cyberpunk night) | M | yes | planned (before 6c Part B) |
| 6 | Tour mode and consistency | L | yes | ✅ approved |
| 6b | Realism pass: walking feel, weather looks, calmer UI | M | yes | ✅ approved |
| 6c | One shared street: shared geometry and looks that see each other | XL | yes | in progress (Part A) |
| 7 | Change highlighting | M | yes | |
| 8 | Evaluation and user study | M | yes | |
| 9 | Extras | M–L each | mixed | |

**Ordering notes**
- Stage 0 picks the city by measured coverage, since everything depends on it.
- Stages 1–3 are frontend-only, giving an early demo.
- **Stage 4 ran before Stage 3** (decided 2026-11-22): they are independent and Stage 5 needs both.
- Evaluation is threaded: timing from Stage 4, warp error in Stage 6, final tables and study in Stage 8.
- Local generation took 26–65 s per pano on the M3 Pro, too slow for the owner, so **Stage 5b moves looks to a hosted model** and cuts them to three presets before Stage 6c builds on them. Tours are still generated ahead of walking.
- **Stage 6c Part A runs before 5b** (owner, 11-29: 6c is the improvement wanted most). Part A (geometry and walking) doesn't depend on looks; 5b comes before 6c Part B, whose shared looks are planned on top of the 5b pipeline.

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
- [x] **Stylization:** SD 1.5 img2img + ControlNet Depth, fixed seed, own denoising loop (`pipeline/stylize.py`). Presets: sunlight, snow, rainy night, autumn, watercolour, ukiyo-e, pixel art, film noir, oil painting, cyberpunk night. SDXL not evaluated. *Superseded by Stage 5b: three presets on a hosted model; this loop stays only as the offline fallback*
- [x] **Sun-aware relighting:** shading map `max(0, n·s)` from depth normals + sun direction, composited into the init image (warm/bright lit faces, cool/dark others, a sky glow at the sun) then diffusion: the plan's fallback, chosen up front because IC-Light needs a different base model and is tuned for portraits. Sky gets no shading. *Not done:* ray-marched shadows
- [x] Op params: prompt, preset, seed, strength, steps, size, sun `{azimuth, elevation}` in the pano's image frame (the frontend converts from the world)
- [x] Backend: `POST /looks`, `GET /looks/{panoId}`, `GET /panos/{id}/looks/{key}.jpg`, `GET /looks/presets`; looks cached in `data/panos/<id>/looks/` with `index.json` (also served by the Vite store, so stored looks work offline)
- [x] Frontend: Looks card (presets, prompt, light, quality), progress in the activity pill (step N/M, time left), **Photo/Look toggle** (`B`), "sun at capture time", instant cache hits, stored looks shown while walking
- [x] MPS: fp16 UNet/ControlNet/text encoder, fp32 VAE, attention slicing

**Done when:** a preset on a demo pano finishes on the M3 Pro (target ≲3 min at 1536×768; actual time recorded) with no seam behind the camera; two sun azimuths give opposite shading matching the sun marker; the UI stays interactive; offline backend disables the prompt panel with an explanation.
*Result (2026-11-24):* 65 s at 1536×768 (25 steps × 0.6 strength), 26 s at 1024×512, plus ~6 s model load once; no seam; sun at ±90° lights opposite facades; offline, the card says new looks need the backend while stored looks still show.
**Fallback:** if IC-Light is weak on streets, use depth-ControlNet img2img with the shading map composited into the init image. If too slow, preview at 1024×512.

---

### Stage 5b: Hosted looks, three presets (M)

**Goal:** the owner's request from 11-29: looks take too long to make locally, and there are too many to get any of them right. So looks are made by a **hosted model through a free API**, and only **three presets** are kept: **Snow, Rainy night, Cyberpunk night**. Each should look clearly right on the demo street before we move on. The viewer side (look drawn over the photo, Strength, Photo detail, weather effects, reveal, Photo/Look) stays as it is.

**Why this provider:** Cloudflare Workers AI has a free daily quota (10,000 Neurons/day) with no card and an official REST API. It hosts **FLUX.2 [klein]**, which edits an input image from an instruction and takes up to 4 reference images (`input_image_0…3`). Those reference images are what tours need for consistency. *(11-29: the SD 1.5 img2img model page now returns 404, so it is no longer counted as a backup.)* Costs from the pricing page: klein-4b ≈ 5.4 Neurons per input 512² tile + 26 per output tile, so a 1024×512 look with its seam pass is ≈ 125 Neurons (≈ 80 looks a day); klein-9b ≈ 1,500 per look (≈ 6 a day). klein runs a fixed 4 steps and has no strength setting, so how much a look changes is set by the prompt and the regions blend afterwards. Other options were checked and rejected as the default: Hugging Face ZeroGPU Spaces give only a few minutes (≈3 calls) a day, HF Inference credits are tiny, and Gemini's image model has no dependable free API tier. A free Colab GPU running our own loop stays the fallback if the spike fails.

**Cut** (removed from the UI and the plan; code removed, cached files left on disk and ignored)
- [x] Presets: sunlight, autumn, watercolour, ukiyo-e, pixel art, film noir, oil painting. Kept: snow, rainy night, cyberpunk night (`PRESETS`, `GET /looks/presets`, Looks card, `precompute_route --presets all`). An older saved choice falls back to the photo
- [x] The free-text prompt box. It can come back once the three presets are good
- [x] **Light** (sun relighting via the shading map) and **Quality** (Standard/Quick): two of the three looks are night scenes, and the API runs at one size. `LookParams` keeps the fields optional so old cache keys still parse
- [ ] Tour consistency choices: one method only (the best one from the spike below); the layer picker goes

**1. Spike first** (go/no-go written up here before building)
- [x] `backend/scripts/spike_hosted_looks.py` built (11-29): demo stops 3, 8 and 14 × 3 presets × `klein-4b` / `klein-9b`; one sheet per preset in `data/eval/spike_5b/` (photo, old local look if stored, each model), time, Neurons and seam numbers per image in `runs.jsonl`
- [x] **Run it** (11-29): **go**. klein-4b, 1024×512 with the seam pass, 3 presets × stops 3, 8, 14:

  | Preset | Seconds per look | Neurons | Seam / neighbouring columns |
  |---|---|---|---|
  | Snow | 10–22 | 115 | 1.9–3.1 / 2.2–3.3 |
  | Rainy night | 8–10 | 115 | 7.4–9.9 / 7.5–9.3 |
  | Cyberpunk | 8–21 | 115 | 3.1–4.5 / 2.8–4.4 |

  No visible seam (the seam differs about as much as any two neighbouring columns). **Snow:** a real overcast winter day (grey sky, no shadows, tyre tracks, snow on cars, roofs and signs); but it reshaped the open market side (stalls and harbour into snow banks with trees), because the prompt asked for "bare trees": fixed in the prompt (`hosted-v1`). **Rainy night:** the best of the three; buildings kept, lit windows and lamps, reflections; it also paints rain streaks. **Cyberpunk:** neon signs with characters, billboards, cables and steam on a smoggy night street; no longer a tint (1b's main complaint). Looks are soft (the model sees 496×240); the rider gets restyled too (hidden while walking). klein-9b not tried (≈ 1,500 Neurons a look)
- [ ] Check: buildings, signs and the lamp post kept; no seam behind the camera; the poles are not smeared; the night looks get lit windows and street lights, not a dark photo
- [ ] Pick the model and write a prompt per preset (instruction style, e.g. "make it a snowy winter day, snow on the ground and roofs, keep every building and sign"). Prompt changes bump `STYLIZE_VERSION`

**1b. Make each look convincing** (owner, 11-29: Cyberpunk "just adds pink and purple lights to the streets", and Snow does not look realistic)

*Why they look wrong now:* every look is made at a moderate strength with the depth ControlNet holding the photo's shapes. The viewer then draws it with **Photo detail**, which takes only the look's colours and tones and keeps the photo's own detail. So nothing new can appear. Cyberpunk turns into a colour tint over a daytime street, and Snow becomes white paint over a sunny summer street, with hard shadows, green trees and blue sky still showing through.

*Cyberpunk night: make it a different city, not a tint*
- [ ] **Add things, not just colour:** the edit prompt asks for new content on the facades: neon signs and kanji/shop boards at storefront height, holographic billboards, cables and LED strips, steam. Strength is high enough for real changes, with only the edges control keeping the street layout. In the spike, compare against the old look
- [ ] **Real night first:** the scene is turned into night before the neon goes on: a dark, smoggy sky, unlit facades and no sunlight shadows. Neon then reads as light *sources* against the dark, not as a pink wash over daylight
- [ ] **Viewer:** Cyberpunk defaults to Photo detail **0** (the look's own detail shows, since the new signs exist only in the look) and Strength 1. An **emissive glow** comes from the look's brightest saturated pixels (bloom in `postShader.ts`, still frames only). The neon is reflected in the wet ground (`effects.ts` reflects the look, not the photo). Rain stays, and the haze picks up the neon colours
- [ ] **Style reference:** one cyberpunk style image (made by us, our own licence) sent as an extra reference image so all panos share one palette and sign style. Kept only if it helps in the spike

*Snow: make it a real winter day*
- [ ] **Change the whole day, not only the ground:** overcast grey sky (replace the blue sky in the sky region, not just tint it), soft light with no hard sun shadows, a cooler white balance, lower contrast and some haze in the distance. The prompt asks for bare trees and people in winter coats. All of this is done in the look, with a matching grade on the photo layer underneath
- [ ] **Snow where it settles:** thick on the ground, roofs, ledges, window sills, parked cars and branches. It stays off walls and doorways, with kerb edges and piles, and tyre tracks and footprints on the street. Up-facing surfaces from depth normals set the per-pixel strength (existing regions); the model makes the texture
- [ ] **Procedural snow cover** (moved here from 6c D): snow on up-facing surfaces in `lookShader.ts` from depth normals with a world-space noise texture, the same at every pano, so the ground snow lines up across panos and the model's own ground snow can be lighter
- [ ] **Falling snow that looks real:** flake size and speed by distance, a slight motion blur on near flakes, gusts that vary density, out-of-focus big flakes close to the camera, and flakes that fade into the fog (`particles.ts`)
- [ ] **Real winter reference:** Helsinki Market Square has winter captures on Mapillary (CC-BY-SA, credited). Use one as a realism check side by side, and try it as a reference image for the snow colour and light

*Rainy night* (no complaint yet; same checks): a real night sky, lit windows and street lights as light sources, and reflections of the look in wet ground

*How we judge "good"*
- [ ] A fixed review sheet: stops 3, 8 and 14 × 3 presets, old local look vs new hosted look vs, for Snow, a real winter capture (`backend/eval/looks_sheet.py` → one image per preset)
- [ ] CLIP check per preset: the look must score higher for "a cyberpunk city at night with neon signs" than for "a normal street with pink lights", and higher for "a snowy street on an overcast winter day" than for "a sunny street with white paint". This flags looks that are only a tint
- [ ] The owner's approval on the sheet is the final check; loop the prompt and viewer defaults until it passes

**2. Backend**
- [x] `pipeline/hosted.py` client (11-29): `CloudflareEditor` (multipart `prompt` + `input_image_0…3` under 512², `width`/`height` 256–1920, `seed`, `guidance`; base64 image back), retries on 429/5xx, `QuotaLedger` (Neurons per UTC day in `data/eval/quota.json`), typed `MissingCredentials` / `QuotaExceeded`; `hosted_look` sends the pano at 496×240 and joins the seam with a second call on the pano rolled by half (cosine blend near the edges); the three instruction prompts (`PROMPTS`). Tests: `tests/test_hosted.py` (mock transport)
- [x] Wired in (11-29): `LookParams.engine = "hosted"` (left out of `to_dict` when unset, so local looks keep their keys) picks the hosted model in `LooksService.make`; the local SD loop stays for params without it. No provider switch needed: the frontend always asks for hosted looks. `create_app(load_editor=…)` injects a fake in tests; `/health` reports `features.hostedLooks` and today's `quota`
- [x] **Equirect handling:** send the pano at the largest size the model takes (2:1 inside its limit); fix the seam with a second call on the pano rolled by 180° and a cosine blend in a band around the seam *(built in `hosted_look`; the spike decides whether the two calls match well enough, or whether the second call should get the first result as a reference)*. The low-resolution look is fine: the viewer uses the look's tones and the photo's detail (**Photo detail**)
- [ ] ~~**Regions for Snow and Rainy night**~~: *dropped after the spike*: the hosted looks keep the facades on their own, and blending night facades back towards the daylight photo would undo Rainy night
- [x] Cache key: `sha1(image bytes, op, params, HOSTED_VERSION + model)`; every look `.json` keeps the source pano, attribution and the model used
- [x] Jobs: the call runs in the job worker with `ctx.progress()` (generating → joining the seam → done) and `ctx.cancelled()`; retries with backoff on 429/5xx. 11 s end to end through the API on stop 8
- [x] **Quota:** a daily Neuron counter in `data/eval/quota.json`; `POST /looks` answers 429 when the free quota is used up and 503 without keys, before queueing. Timings go to `data/eval/timings.jsonl` (`look.hosted`)

**3. Tours with the hosted model**
- [ ] Consistency: warp the previous stop's look into the next stop through both depth maps (`consistency.warp_to`, unchanged) and send it as a second reference image; then composite: covered pixels lean on the warped look, new areas on the fresh result, feathered edges. Colour lock to the first stop
- [ ] Measure `warp_error` on the 20 demo stops for each preset; target below the local result (Snow 12.3)
- [ ] Precompute all three presets for the demo route (60 looks, ~120 calls with the seam pass, spread over a few days of free quota; `precompute_route` is resumable) and ship them in the dev store so the demo works offline

**4. Frontend**
- [x] Looks card: three preset buttons, the status line and **Options** (Strength, Photo detail, Weather effects). Prompt, Light and Quality controls removed. *Not done:* thumbnails on the buttons
- [ ] Activity pill shows the hosted job (uploading / generating / finishing) with Cancel; the quota message when the limit is hit; offline or no token → the card explains and stored looks still show
- [x] *Partly (11-29):* each preset starts at its own Photo detail (`LOOK_PRESETS` in `looks/params.ts`: Snow 0.3, Rainy night 0.25, Cyberpunk 0). Still to do: per-preset viewer defaults stored with the preset (`GET /looks/presets`): Strength, Photo detail, glow and effects (`looks/effects.ts`): snow particles + overcast fog for Snow, rain + wet ground for Rainy night, rain + wet neon reflections + coloured haze + glow for Cyberpunk (see 1b)

**Done when:**
- On the demo street, each of the three presets is made in **≤ 20 s** per pano (vs 26–65 s locally), with no visible seam, and keeps the buildings, signs and lamp post.
- The owner looks at all three on stops 3, 8 and 14 and approves each one. This is the "perfected" check, so tweaks loop here until they pass. Cyberpunk shows new neon signs on a night street, not a tint over daylight; Snow shows an overcast winter day with snow settled on horizontal surfaces and no sunny shadows or blue sky; both pass the CLIP "not just a tint" check.
- A 10-stop tour in one preset generates in ≤ 5 min with warp error ≤ 12.3.
- No token, no network or an empty quota each fail soft with a clear message, and stored looks still work offline.
- Attribution (Mapillary creator + CC-BY-SA, plus the model used) is on screen and in every look `.json`.

**Fallbacks:** if FLUX.2 [klein] changes the buildings too much, use SD 1.5 img2img on Workers AI at low strength with the regions blend. If no hosted model keeps the architecture, run our own SD + ControlNet loop on a free Colab/Kaggle GPU behind the same `LooksProvider` (the Stage 4 notebook item). If the free quota is too small for the demo, precompute over several days and cache.

**Risks:**
- Cloudflare can change models, limits or the free tier; the provider interface and cache keep stored looks working whatever happens.
- Pano images leave the machine. They are public CC-BY-SA Mapillary images with faces and plates already blurred, and only the backend sends them.
- The small input size of the edit models: if the look is too soft even with Photo detail, edit 4 perspective crops (front, right, back, left) and stitch them back with the depth-normal blend.

---

### Stage 6: Tour mode and consistency (L)

**Goal:** Let users **find any place, pick a short route, generate a vibe for the whole route up front**, then walk it with stable looks and smooth in-between views. The Helsinki demo route ships precomputed so the demo is instant and offline.

**Find and pick**
- [x] **Place search** (`map/search.ts`): Nominatim with caching and ≤1 request/s; search on Enter only (Nominatim's policy forbids search-as-you-type, so no debounce); flies the map there, expands it and loads the nearest pano
- [x] **Route picker** (`tour/`): **Follow street** steps along links in the view direction; **Record my walk** adds each pano you walk to; cap 25; route line and stop count on the map; saved as `data/routes/<routeId>.json`. *Not done:* click waypoints on the map

**Generate**
- [x] **Tour job:** `POST /tours` with route + vibe runs fetch (stored equirect, else Mapillary 2048 px with the `.env` token) → depth (`DepthService`) → look per stop, in walking order; finished stops are published while it runs (stop colours on the route line); resumable; cancellable
- [x] Walking is allowed as soon as the first panos are ready; unfinished stops show the photo (the card says "N/M stops ready" instead of a per-pano badge)
- [ ] **Local geometry:** *not done* (the plan's fallback: per-pano depth with SfM positions); planned in Stage 6c A

**Consistency layers** (each measured)
1. [x] Fixed seed + same prompt + depth ControlNet (baseline)
2. [ ] Key-pano style anchor via IP-Adapter: *not done* (another ~2.5 GB of weights; warp-and-refine already beats the baseline)
3. [x] **Warp-and-refine:** backward-warp the previous stop's look through both depth maps and SfM poses (`pipeline/consistency.py`); differential img2img: covered areas at strength 0.38, disoccluded areas at the preset's strength
4. [x] Colour lock: LAB statistics matched to the first stop (optional; measured no gain on top of 3)

**Walk**
- [ ] Depth-warp transitions use the route geometry: *not done* (needs local geometry); walking uses Stage 4's per-pano depth warp. Planned in Stage 6c A5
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
- [ ] Pose refinement, free walking and Gaussian splatting: *not done*, moved to Stage 9 (stretch); pose refinement and splatting moved again into Stage 6c on 11-29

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

### Stage 6c: One shared street (XL)

**Goal:** the owner's report from 11-29: neighbouring panos look unrelated once a look is on (each Snow is made on its own), and walking shows objects fading in and popping instead of moving like the real world. Both have one cause: **every pano is its own little world.** It has its own monocular depth and its own diffusion run, so the same lamp post sits in two places and gets two different coats of snow. The fix is to give neighbouring panos shared things: **one geometry for a stretch of street, and looks that see each other.** The big pieces come first (A shared geometry, B shared looks, C splats if needed); the quick wins (D) come last because they don't fix the cause.

**Measure first** (so every part is judged by numbers, not by eye alone)
- [x] `backend/eval/walk_consistency.py`: for each step of the demo route, both panos are rendered from the walk's midpoint through their own depth (`consistency.splat_to`, a new forward splat with a z-buffer, camera rig removed, cracks filled). Where both see a surface it measures:
  - **doubling**: how far distinct corners of A's render move to reach B's (Lucas–Kanade, kept only when tracking back returns within 0.5 px), in degrees: the ghost a fade shows; split above the horizon (facades, poles, signs) and below it (ground);
  - **pop area**: the share of tracked corners shifted by more than 1°;
  - **slide**: how far surfaces slide during the step because the two depths *disagree*, (step/2)·|1/dA − 1/dB|. Depth that is wrong the same way in both panos still doubles, so slide can be small while doubling is large;
  - colour L1 for reference.

  *Changed from the plan:* no LPIPS (not installed; tracking measures the doubling directly). Tried and dropped: a per-pixel distance gap (overstates ground seen at a shallow angle) and dense optical flow (on cobblestones it reported ~1.7° where checked corners moved 0.66°). Renders use 4× oversampling so magnified near ground has no cracks. Runs append to `data/eval/consistency.jsonl`; `--poses sfm` uses the reconstruction's shots instead of the app's poses.
- [x] **Baseline, photos with current depth** (19 steps, 1024×512, 11-29):

  | Run | Doubling | Above horizon | Ground | Pop area | Slide |
  |---|---|---|---|---|---|
  | baseline | 3.94° | 3.59° | 8.12° | 86% | 6.80° |

  Patch checks (phase correlation) on step 16→17: the far facades line up within 0.1 px, while the near ground and the crosswalk are shifted by about 4–5°. On 3 m steps the slide is only about 1.4°, yet the doubling is still about 3.4°: our depth was wrong *the same way* in both panos (see A1). The Snow look baseline stays the logged tour numbers (independent 18.3, warp-and-refine 14.3 on 6 stops; 12.3 over all 20); the looks are not on this machine.
- [x] Six A/B frame pairs per run (`data/eval/walk/frames/<label>_*.jpg`: render from A, render from B, A's render with tracked corners coloured by shift)

**A. Shared geometry** (fixes the popping; the base for B). *Result: A1 and A2 meet the walking target; A3–A6 were tested or judged not needed, see below.*
1. [x] **Spike: Mapillary's own reconstruction.** Image fields `sfm_cluster` (an OpenSfM reconstruction with 3D points) and `mesh` (per image) for the 20 demo stops: download, decode, check point counts and how well the points land on the photos through `computed_rotation`. Go/no-go written up here. *Fallback:* triangulate our own points from SuperPoint/LightGlue matches between neighbours (Stage 9's pose refinement, moved here)

   **Result (11-29): go.** Loader in `pipeline/sfm.py`; spike in `backend/scripts/spike_sfm.py` (output `data/eval/sfm/spike.json`, overlays in `data/eval/sfm/overlays/`).
   - **Coverage:** every demo stop has an `sfm_cluster` (two reconstructions: 5 and 15 stops, 75 shots and ~32k points each, ~1.3 MB zlib JSON) and a `mesh`. Shots are keyed by their own IDs, so stops are matched by capture time (20/20).
   - **Poses:** the shot rotations are exactly `computed_rotation` (0.0° difference), and the shot centres are within 0.1 m of `computed_geometry`. Our poses already *are* this reconstruction's poses, except that we put every camera at z = 0 (`computed_altitude` falls 0.9 m along the route).
   - **Points:** about 10k points within 60 m per stop. Drawn on the photos they trace the facades, the market tents and the kerbs, so they line up. (Their colours don't match the photos well, so colour can't be the alignment check: the colours come from other shots.)
   - **Our depth disagrees with them.** Keeping only the nearest point per 8×8 px cell, the ratio of point distance to our depth is: 1.7× at 8–20 m, 1.4× at 20–80 m (tight spread above the ground), and noisy closer in. The reconstruction's ground sits about 2.7 m below the camera, where we assume 2.2 m. Some "ground" points lie far below the ground (up to ~15 m, probably bad matches across the harbour water), so calibration must drop points well below the ground plane.
   - **What this means:** walking moves the camera by the reconstruction's steps, but our depth is about 1.5× too short in that frame. That gives parallax of the wrong size: the slide and doubling measured above. A2 fits our depth to these points. A3 (pose refinement) has little to fix against this reconstruction; it is only needed where two stops come from different clusters (stops 5→6 here) or where a stop has no cluster.
   - The per-image `mesh` was downloaded but not yet examined.
2. [x] **SfM-calibrated depth** (`pipeline/calibrate.py`): project the shared 3D points into each pano and fit a smooth log-scale correction field to the monocular depth (robust loss, sky and rig excluded, ground-height prior kept). Neighbours then agree by construction instead of through the per-step ratio in `depthAgree.ts`. Stored as a new depth version (`depth.json` gets `calibration: {source, points, residual}`); `precompute_depth --calibrate`
   **Result (11-29):**
   - **Built:** `pipeline/calibrate.py` fits log(point distance / our depth) per pano. The global part depends on our log depth (squash with distance) and the direction, fitted with Huber IRLS. A ground prior pulls the ground to the reconstruction's camera height. A local field adds the point residuals smoothed over 4°, weighted by how many points support it.
   - **Point filters:** 1.5–80 m, not on the rig, at most 1 m below the reconstruction's ground, and only the nearest point per 8 px cell.
   - **In the app:** the depth job calibrates through `api/calibration.py` (cluster cached in `data/eval/sfm/`, fails soft to the raw depth) and keeps `depth_raw.png`. `precompute_depth --calibrate` upgrades stored depth; `scripts/calibrate_depth.py` writes trial variants (`--out`, `--no-local`).
   - **Fit:** about 900 visible points per stop, camera height 2.1–2.3 m. The median |log ratio| to the points goes from 0.45 to 0.12 (global) and 0.08 (with the local field).
   - **Walking (demo route, 19 steps, tracked corners):**

     | Depth | Doubling | Above horizon | Ground | Pop area | Slide |
     |---|---|---|---|---|---|
     | raw (baseline) | 3.94° | 3.59° | 8.12° | 86% | 6.80° |
     | **calibrated (adopted)** | **0.75°** (−81%) | **0.75°** (−79%) | **0.82°** (−90%) | **29%** (−66%) | **1.42°** (−79%) |

     The global fit alone gets most of this (with dense flow, which overstated the ground: 1.46° vs 1.32° with the local field). The step between the two reconstructions (5→6) is no worse than the rest, so the two clusters agree.
3. [ ] **Pose refinement:** *not needed for now.* The app's poses already are the reconstruction's; walking with the shots' exact positions and heights (`walk_consistency --poses sfm`) measured the same (0.76° doubling, 31% pop area). Revisit for panos without a reconstruction.
4. [ ] **Fused street geometry:** *tried in a first form and dropped.* Each stop's calibrated depth was fused with its two neighbours on each side (their depth projected into its view, averaged in log space where they agree within 16%, two passes, the rider area filled from the neighbours). The depths then agree twice as well (slide 1.42° → 0.62°), but the doubling the viewer would show did not improve (0.81° vs 0.75°; pop area 31% vs 29%). What is left is not disagreement between the two depths, so a fused mesh (Open3D TSDF, segment `mesh.glb`) is not built for walking. Part B can use calibrated per-pano depth (its fallback) and build a mesh only if the appearance map needs one.
5. [ ] **Render on the shared surface** (a `geometry` warp mode): *not built*, for the same reason. If the owner still sees popping in the viewer with calibrated depth, look first at what the measure doesn't cover: the viewer's blend and timing, objects right next to the camera, and depth edges.
6. [ ] **Leftover errors** (blend each pixel by agreement; flow correction per pair): *not built*; the first candidate if the owner still sees doubling.

**B. Shared looks: one appearance map per street** (fixes unrelated snow between neighbours; rewritten 11-29 twice: for the hosted model from Stage 5b, then around the appearance map at the owner's request)

The idea: a look is given to the **street's surfaces once**, then projected back into every pano. The same building wears the same snow whichever pano you stand at, because it is literally the same pixels. Only keyframes cost API calls; the other stops are renders.

1. [ ] **Appearance map** (`pipeline/appearance.py`), built per segment on A's fused mesh. *(11-29: A dropped the mesh, so start from calibrated per-pano depth, which now agrees between neighbours: a keyframe's look is projected into each stop through the two depths, and "owners" are per stop pixel instead of per mesh vertex. Build a mesh only if that leaves seams.)*
   - **Keyframes:** about every 4th stop of the segment, plus extra stops where the mesh has surfaces no keyframe sees well.
   - **Paint in order, never average:** the first keyframe owns every surface it sees. Each later keyframe owns only surfaces nobody owns yet, or surfaces it sees much better. "Better" means closer and more head-on (score = cos(angle) / distance), with a margin so owners don't flip. Averaging two different coats of snow would blur both.
   - **No UV atlas:** the looks stay as keyframe images. The map is an **owner keyframe per mesh vertex** (`owners.bin`, smoothed so owner borders follow edges, not single triangles). A surface point's look is its owner's pixel, projected through that keyframe's pose. Saved in `data/geometry/<segmentId>/looks/<lookKey>/` with the keyframe looks, owners and a manifest; the cache key covers the mesh, the keyframe look keys and `APPEARANCE_VERSION`.
   - **Sky:** one shared sky dome per segment, taken from the first keyframe's sky (sky mask from depth), so the sky doesn't change from stop to stop either.
2. [ ] **Keyframes agree with each other:** keyframe *k* is made with the appearance map so far rendered into its view as a reference image (`input_image_1`) and as the start of its composite. It repaints only what no earlier keyframe owns; everything owned is kept. This replaces the per-stop neighbour references of the first draft.
3. [ ] **Bake each stop's look** (`bake_stop`): render the appearance map into the stop's equirect (mesh surfaces from their owners, sky from the dome). What the mesh doesn't hold is filled from the stop's **own** call composited in:
   - **Things that move or aren't in the mesh** (people, cars, the rider: the SegFormer and `rig.png` masks): use the stop's own fresh call, or the photo for Snow, where people can just stay as they are.
   - **Small holes** (surfaces no keyframe saw): a low-strength fill from the stop's own call, feathered.
   - The result is saved as a **normal look file** for that stop (`.json` with source pano, attribution, and `appearance: {segmentId, keyframes}`), so the viewer, the Strength and Photo detail sliders, the cache lookups and the tour manifest work unchanged. Stops without geometry fall back to the 5b warp-and-composite.
4. [ ] **Bake only what doesn't depend on the viewpoint:** snow, wet darkening, lit windows, signs and colour. Reflections on wet ground and neon glare move with the viewer, so they stay in the shader effects (`looks/effects.ts`). Prompts for keyframes ask for diffuse looks only (no strong reflections); a prompt change bumps `STYLIZE_VERSION`.
5. [ ] **Tours and the Looks card:** a tour job makes keyframes first, then bakes all stops (stops become usable as their segment's keyframes finish). Making a look on one pano from the Looks card builds the appearance map of its segment if geometry exists, so walking on shows the same look at once. The quota counter counts keyframes, not stops.
6. [ ] **Walking with the map:** in the `geometry` warp mode (A5), a step between two baked stops shows the same surface look from both sides, so the look can't pop. Optional: the viewer reads the appearance map directly (owners + keyframe looks as textures) for views between stops; built only if baked stops still show a seam mid-step.

**C. Gaussian splatting** (only if A still leaves visible ghosting; moved from Stage 9)
- [ ] One segment as a test: perspective splits of the panos → gsplat/OpenSplat on the Mac, seeded with A's refined poses and SfM points instead of a fresh COLMAP run; a three.js splat renderer as another warp mode. Splats would replace the mesh in walking; the appearance map's owners carry over by assigning each splat to the keyframe that sees it best

**D. Quick wins** (cheap; done after A and B, where they still help)
- [ ] **Chain looks while walking:** a look made from the Looks card anchors itself to a neighbour's look with the same params, if there is one; looks for the next 2–3 panos in the walking direction are prefetched in the background (after `depth.setWalking(false)`)
- [ ] *Procedural snow cover: moved into Stage 5b (1b)*
- [ ] **One palette per route:** colour lock every keyframe to the route's first keyframe, so segments match where they meet

**Done when:**
- The measurements show **midpoint disagreement and pop area at least 40% below the baseline** on the demo route. *Met 11-29 with calibrated depth: doubling −81%, pop area −66%.*
- Holding ↑ on the demo street shows facades and the lamp post moving with parallax, with no visible doubling. A still pano looks exactly as before. *Owner to check in the app.*
- **Snow on the 20 demo stops has a mean warp error ≤ 9** (now 12.3 with warp-and-refine, 18.3 independent). **On mesh surfaces** it is within 1.5 of the photo-only floor (the warp error of the plain photos, which measures geometry error alone). Two neighbouring stops look like the same snowy street side by side.
- The 20 demo stops need about 6 keyframe calls per preset instead of 20 (plus the seam pass).
- Walking still holds 60 fps (p95 ≤ 17 ms), and every part fails soft to today's per-pano depth warp when geometry or calibration is missing.

**Fallbacks:** if `sfm_cluster` is missing or too sparse, use our own LightGlue triangulation (A1). If TSDF meshes are too noisy, keep calibrated per-pano depth (A2), which alone should remove most of the scale drift. If the mesh is too rough for the appearance map (looks land on the wrong surface, roof snow in the sky), bake from calibrated per-pano depth instead, with each stop owned by its nearest keyframe; failing that, keep the 5b warp-and-composite.

**Risks:**
- Mapillary reconstructions may cover only part of a sequence.
- Fused meshes smear things that move (people, cars, the rider), so the rig and SegFormer "person/vehicle" masks are excluded from fusion.
- Mesh size in the browser.
- Reference images count against the free quota (more Neurons per call); keyframes keep the count low.
- Owner borders on the mesh can show as seams where two keyframes' looks meet; smoothing the owners, the colour lock and the photo's detail on top should hide them, and the eval frames check it.
- Keyframe looks are low resolution (FLUX.2 klein works below 512 px), and projecting them stretches them on surfaces seen at a slant; the viewer's Photo detail keeps the sharp detail from the photo.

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
4. **Free walking (L):** move continuously with WASD along a corridor of the street, rendering from the nearest 2–3 panos instead of stepping pano to pano. Builds on the 6b depth blend and, once built, the Stage 6c street geometry. *(From the 11-28 brainstorm.)*

*Pose refinement and 3D Gaussian splatting moved into Stage 6c (A3 and C) on 11-29.*

---

## 5. Minimum viable demo

**Essential:** Stages 0–4 (map, viewer, walking, time travel, weather, depth-warp); Stage 5b's three hosted presets with preview and before/after; Stage 6 reduced (place search, route picker + tour job, seed lock, warp-and-composite, colour lock, precomputed Helsinki route in all three presets); Stage 8 eval tables.

**Stretch, in order:** route geometry fusion and shared looks (Stage 6c) → change highlighting → user study → fly-through → audio → narrated tour → Gaussian splatting.

**No-backend fallback:** Stages 0–4 with precomputed depth on disk, plus the precomputed Helsinki tour, still give a time-travelling, weather-aware explorer with depth-warped walking and the three looks.

---

## 6. Risks and open questions

Stage-specific fallbacks are listed with each stage. Cross-cutting risks:

| Risk | Mitigation |
|---|---|
| Sparse multi-year 360° coverage | City chosen by measurement; separate multi-year spots if needed |
| Sparse coverage in user-searched places | Show coverage after search; route picker only snaps to existing panos; clear "no imagery" state |
| MPS gaps (unsupported ops, fp16 VAE) | `PYTORCH_ENABLE_MPS_FALLBACK=1`, fp32 VAE, Colab fallback |
| Look generation speed / free quota | Hosted model (Stage 5b) instead of the Mac; tours generated up front and walkable progressively; route cap; demo precomputed and cached; local loop as offline fallback |
| Hosted API changes or goes away | `LooksProvider` interface; cached looks keep working; Colab fallback |
| Nominatim usage policy | Debounce, cache, ≤1 req/s, generic User-Agent |
| CC-BY-SA share-alike | Attribution in UI, `meta.json`, report; derived looks inherit the licence |

**Open questions** (non-blocking)
1. **Deadline** for demo and report: sets how far down the stretch list we go.
2. **Route cap** for user tours (~10 vs ~25 panos), to be set once Stage 5b's per-call time and Neuron cost are known (the daily quota may set it).
3. **Free-text prompts:** bring them back after 5b, or keep the app to the three presets?
