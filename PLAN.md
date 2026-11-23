# chronos-view-v2: Implementation Plan

> Status: **v3. Stages 0–2 approved (`stage-0`…`stage-2`); Stage 4 done, awaiting approval (done before Stage 3).** City: Helsinki Market Square (see [SPIKE_RESULTS.md](SPIKE_RESULTS.md)). We build one stage at a time. At the end of each stage we stop, run it, test it manually, and wait for a go-ahead.
>
> **Decisions so far** (full log in [HANDOFF.md](HANDOFF.md)):
> - **Free only.** No paid services, no services that need a card (so no Google Maps Platform).
> - **Mapillary** for imagery; **MapLibre + OpenFreeMap** for the map.
> - **GPU = our Macs** (M3 Pro 36 GB, plus a teammate's M5) through PyTorch MPS. Free Colab/Kaggle is an optional booster only.
> - **Test area is flexible.** We pick the city with the best multi-year Mapillary 360° coverage. The goal is that the idea works and looks great.
> - No ethics approval needed for the user study.
> - Single track (no frontend/backend split), but every stage must be **hand-off-able**: `CLAUDE.md` + `HANDOFF.md` are updated at the end of each stage.

---

## 0. Ground rules

### 0.1 Cost policy: everything is free and needs no card

| Need | Free choice | Notes |
|---|---|---|
| 360° street imagery | **Mapillary API v4** | Free account plus client token. CC-BY-SA 4.0, so ML derivatives are allowed with attribution |
| 2D map | **MapLibre GL JS** + **OpenFreeMap** tiles | No key or account. OSM attribution required |
| Coverage overlay | Mapillary vector tiles | Same token |
| Historical weather | **Open-Meteo archive API** | Free for non-commercial use, no key |
| Sun position | `suncalc` | Local maths |
| ML models | Depth Anything V2, SD 1.5, ControlNet, IC-Light, IP-Adapter, Mask2Former, OpenCLIP, FILM | Open weights |
| Compute | **Apple Silicon via PyTorch MPS** (M3 Pro 36 GB, M5) | Optional: Colab/Kaggle free GPUs for big batches |
| Narrated tour (extra) | Local LLM via Ollama | Runs on the Mac |
| Audio (extra) | CC0 sounds | |
| User-study hosting | GitHub Pages | Static; ratings exported as JSON |

Google Street View is **out of scope** (it needs a billing account). The `PanoSource` interface still makes it easy to add later.

### 0.2 Hand-off workflow (so any teammate or Claude session can pick up)

- **`CLAUDE.md`** is stable project context: what it is, repo map, commands, conventions, rules. Read first by Claude Code and by humans.
- **`HANDOFF.md`** is living status: current stage, what's done, how to test it, known issues, decisions log, next steps.
- **`PLAN.md`** (this file): the roadmap; stage checkboxes are ticked as tasks complete.
- **`README.md`**: setup and run instructions for humans.
- **End-of-stage ritual** (part of every stage's "done when"): tick checkboxes, update `HANDOFF.md` (status, manual test script, known issues), update `CLAUDE.md` if commands or conventions changed, update `README.md`, commit, and tag `stage-N`.
- Git: work on `main` with small commits; one tag per finished stage, so anyone can `git checkout stage-3` to see a known-good state.
- Python: one venv at repo root `.venv` (Python 3.12). Node 22 for the frontend.

---

## 1. Architecture overview

### 1.1 Components

**Frontend** (Vite + TypeScript + three.js; plain TS, no UI framework)

| Module | Responsibility |
|---|---|
| `frontend/src/map/` | MapLibre map: click-to-load, Mapillary coverage layer, position marker, heading cone, demo-route line |
| `frontend/src/viewer/` | three.js panorama viewer: drag-to-look, scroll-zoom, nav arrows, shader overlays (year blend, weather, change outlines) |
| `frontend/src/sources/` | `PanoSource` interface; `MapillaryPanoSource` (primary), `LocalPanoSource` (our exports/cache in `data/panos/`) |
| `frontend/src/transitions/` | `Transition` interface; `CrossfadeTransition`, `DepthWarpTransition` |
| `frontend/src/weather/` | Open-Meteo client, suncalc wrapper, historical vs creative state, shader/particle effects |
| `frontend/src/ui/` | Info panel, attribution bar, year selector and scrub slider, prompt box and presets, job progress, error toasts |
| `frontend/src/backend/` | Typed FastAPI client (configurable URL, health check, job polling). Fails soft |
| `frontend/src/core/` | State store, shared types, coordinate maths, typed errors, config |

**Backend** (Python 3.12 + FastAPI; runs on the Mac with `device=mps` by default; `cuda`/`cpu` also supported, so Colab works unchanged)

| Module | Responsibility |
|---|---|
| `backend/api/` | FastAPI app, routes, CORS, job queue with progress, disk cache |
| `backend/pipeline/` | Equirect utilities, depth, stylization, relighting, consistency, segmentation/change detection |
| `backend/eval/` | Warp error, CLIP score, timing, route runner, CSV/Markdown writer, study aggregation |
| `backend/scripts/` | Precompute a route, render a fly-through video |
| `notebooks/` | Optional Colab notebook (backend through a cloudflared tunnel) for heavy batches |

**Data** (`data/`, gitignored except `routes/`)

```
data/
  panos/<panoId>/
    equirect.jpg          # cached equirectangular image
    meta.json             # lat, lng, heading, capturedAt (exact), panoId, source, links, attribution, pose
    depth.png             # 16-bit depth, same layout as equirect
    looks/<cacheKey>.jpg  # relit/stylized results
  routes/demo.json        # ordered pano IDs for the demo route (per year)
  eval/                   # results.csv, results.md, timings.jsonl
  study/                  # user-study pairs and ratings
```

### 1.2 Data flow

```mermaid
flowchart LR
  subgraph Browser["Frontend (Vite + TS + three.js)"]
    MAP[map/ MapLibre] -->|click lat,lng| SRC
    SRC[sources/ PanoSource] -->|equirect + metadata| VIEW[viewer/ three.js]
    SRC -->|captures by year| UI[ui/ year slider, info, prompt]
    UI --> VIEW
    WX[weather/ Open-Meteo + suncalc] --> UI
    WX -->|sun dir, effects| VIEW
    TR[transitions/ crossfade, depth-warp] --> VIEW
    BC[backend/ client] --> VIEW
  end

  subgraph Free["Free external services"]
    MPL[Mapillary Graph API + vector tiles]
    OFM[OpenFreeMap tiles]
    OM[Open-Meteo archive]
  end

  subgraph Disk["data/ (local disk)"]
    PANOS[(panos/ equirect, meta, depth, looks)]
  end

  subgraph BE["Backend (FastAPI on Mac via MPS; optional Colab)"]
    API[api/ routes + jobs + cache]
    PIPE[pipeline/ depth, ControlNet, IC-Light, segmentation]
    EVAL[eval/ metrics + study]
    API --> PIPE
    EVAL --> PIPE
  end

  MAP <--> OFM
  MAP <--> MPL
  SRC <--> MPL
  SRC <-->|LocalPanoSource via Vite dev plugin| PANOS
  WX <--> OM
  BC <-->|HTTP localhost or tunnel| API
  API <--> PANOS
  UI -->|Export| PANOS
```

### 1.3 Key interfaces (sketch)

```ts
interface PanoSource {
  readonly name: 'mapillary' | 'local';
  findNearest(lat: number, lng: number, radiusM?: number): Promise<PanoRef | null>;
  getMetadata(panoId: string): Promise<PanoMetadata>;   // fast; links may be empty
  getLinks(panoId: string): Promise<PanoLink[]>;        // added in Stage 1 (needs a neighbourhood query)
  getEquirect(panoId: string, opts?: { size?: 'preview' | 'full'; signal?: AbortSignal }): Promise<ImageBitmap>;
  getHistory?(panoId: string): Promise<HistoricalCapture[]>; // captures near the same spot, any year
}

interface PanoMetadata {
  panoId: string; source: string;
  lat: number; lng: number;
  heading: number;              // degrees clockwise from north at the image centre column
  capturedAt: string;           // ISO timestamp (exact for Mapillary)
  links: { panoId: string; heading: number }[];
  attribution: string;          // always displayed: "© <creator> / Mapillary, CC-BY-SA 4.0"
  pose?: { lat: number; lng: number; altitude?: number; rotation?: [number, number, number] }; // SfM-refined
}

interface Transition {
  readonly name: string;
  prepare(from: PanoState, to: PanoState): Promise<void>;
  update(t: number): void;   // t ∈ [0,1]
  dispose(): void;
}
```

Typed errors: `MissingTokenError`, `NoImageryError`, `RateLimitError`, `BackendOfflineError`, `NetworkError`. **Every backend-dependent feature is disabled, with an explanation, when the backend is offline. Everything else keeps working.**

### 1.4 How Mapillary maps onto our features

- **Find nearest:** Graph API `GET /images?bbox=…&is_pano=true&fields=id,geometry,computed_geometry,captured_at,compass_angle,computed_compass_angle,computed_rotation,sequence,thumb_2048_url,thumb_original_url,creator`, then the closest by haversine.
- **Equirect:** `thumb_2048_url` for a preview, then `thumb_original_url` for full resolution. Single images, no tile stitching.
- **Neighbour links:** derived from the previous/next image in the same sequence plus the nearest pano per direction sector (≈20 m) from other sequences, so arrows also appear at junctions.
- **Time travel:** nearby panos from other sequences with a different `captured_at` year.
- **Exact timestamps:** real hourly weather and the exact sun position.
- **SfM poses** (`computed_*`): more accurate relative poses for depth-warp and year alignment.
- **Attribution and licence:** creator plus CC-BY-SA on screen and in `meta.json`. Derived looks inherit CC-BY-SA. Mapillary already blurs faces and licence plates.

### 1.5 Conventions

- World frame: local ENU metres around the route origin. Yaw 0 = north, clockwise positive.
- Equirect column `u ∈ [0,1)` maps to yaw `heading + (u − 0.5)·360°`, with `heading = computed_compass_angle`: **verified in Stage 0** (SPIKE_RESULTS.md). From Stage 1 the viewer uses the full SfM `computed_rotation` (levels tilted captures); the heading formula is its level-camera special case.
- suncalc azimuth (from south, westward) converts with `bearing = azimuth_deg + 180`, in one tested helper.
- Camera height default 2.5 m (configurable).
- Start location comes from config (`VITE_START_LAT/LNG`), set to the city chosen in Stage 0.

---

## 2. Staged roadmap

### Ordering rationale

Your order, with four changes:

1. **Stage 0 coverage spike first.** It picks the city with the best multi-year 360° coverage, which everything else depends on.
2. **Change highlighting moves to Stage 7** (it needs the backend).
3. **Stages 1–3 are frontend-only**, giving an early, demoable app.
4. **Evaluation is threaded:** timing from Stage 4, warp error in Stage 6, final tables plus study in Stage 8.
5. **Stage 4 runs before Stage 3** (decided 2026-11-22). Neither depends on the other; Stage 5 needs both. Depth-based fog moved from Stage 4 to Stage 3.

With a 36 GB M3 Pro, ML runs locally. Generation is still slow (minutes per pano), so the demo relies on **precomputed looks** and live prompts run in the background.

| # | Stage | Size | Needs backend |
|---|---|---|---|
| 0 | Scaffold, handoff docs, coverage spike, city choice | S | no |
| 1 | Street View foundation (Mapillary + MapLibre + three.js) | L | no |
| 2 | Time travel: year switch + scrubbing | M | no |
| 3 | Real weather, sun, cheap effects | M | no |
| 4 | Backend skeleton, depth, smooth walking | L | yes |
| 5 | ML relighting and stylization | L | yes |
| 6 | Temporal consistency + precomputed route | L | yes |
| 7 | Change highlighting | M | yes |
| 8 | Evaluation + user study | M | yes |
| 9 | Extras and stretch goals | M–L each | mixed |

Every stage's "done when" implicitly includes the **end-of-stage ritual** (§0.2).

---

### Stage 0: Scaffold, handoff docs, coverage spike, city choice (S)

**Goal:** Set up a runnable empty project with handoff docs, and choose the city and demo route based on measured Mapillary 360° coverage across years.

**Tasks**
- [x] `git init`, `.gitignore`, repo-root `.venv` (Python 3.12) *(done during planning)*
- [x] `CLAUDE.md` and `HANDOFF.md` skeletons *(done during planning)*
- [x] `.env.example` (`VITE_MAPILLARY_TOKEN`, `VITE_BACKEND_URL`, `VITE_START_LAT/LNG`; backend `CHRONOS_DATA_DIR`, `CHRONOS_DEVICE=mps`, `CORS_ORIGINS`)
- [x] Vite + TS + three.js skeleton with the module folders; ESLint/Prettier; Vitest
- [x] FastAPI skeleton with a `/health` route; `backend/requirements.txt`; pytest; a check that PyTorch sees MPS
- [x] **Coverage spike** (`scripts/coverage_spike.ts`, run with `npx tsx`): uses Mapillary **vector tiles** (the z14 `image` layer has `is_pano`, `captured_at`, `sequence_id`, so it's efficient over whole cities) to score candidate areas. For each candidate it reports:
  - pano count per year, number of sequences
  - **multi-year spots** (≈10 m cells with panos from ≥2 years) and the year spread
  - **best route candidates**: about 15–25 consecutive panos along a street, ideally with ≥2 years along the same stretch
  - Candidates to measure: Berkeley campus (original), plus a handful of other cities chosen for likely dense 360° capture (we only measure, we don't assume). You can add any city
- [x] Visually check about 5 top-scoring panos per finalist (stitching quality, orientation, timestamps plausible), and verify the heading convention
- [x] Write `SPIKE_RESULTS.md`, pick the city plus demo route, and record the decision in `HANDOFF.md`
- [x] README v0: create a Mapillary token, set up `.venv`, run frontend and backend

**Files:** repo root, `frontend/`, `backend/api/main.py`, `scripts/coverage_spike.ts`, `SPIKE_RESULTS.md`, `README.md`, `CLAUDE.md`, `HANDOFF.md`
**Libraries/APIs:** Vite, TypeScript, three.js, FastAPI, uvicorn, PyTorch; Mapillary vector tiles + Graph API; `@mapbox/vector-tile`, `pbf`
**Done when**
- `npm run dev` shows an empty two-pane page; `/health` reports `device: mps`
- `SPIKE_RESULTS.md` has a ranked city table and a chosen demo route with ≥2 years at some stops
**Risks/fallback**
- No city has multi-year panos along one route: settle for a route in one year plus 2–3 separate multi-year spots for the time-travel demo.

---

### Stage 1: Street View foundation (L)

**Goal:** Click the map, see the nearest 360° panorama in our three.js viewer, walk between panoramas, and export them.

**Tasks**
- [x] `map/`: MapLibre (OpenFreeMap style) at the configured start; Mapillary pano coverage layer; click handler; marker plus heading cone synced with the viewer; attribution
- [x] `viewer/`: equirect on an inverted sphere; drag-to-look; scroll for FOV zoom (30–100°); custom `ShaderMaterial` (`uPanoA`, `uPanoB`, `uMix`) from day one
- [x] Nav arrows from derived links (sequence prev/next plus nearest-per-sector)
- [x] `sources/MapillaryPanoSource`: nearest search, metadata mapping, preview-then-full loading with `AbortSignal`, link builder, caches, rate-limit backoff
- [x] `sources/LocalPanoSource`: reads `data/panos/*/meta.json` through a Vite dev-server plugin
- [x] Source switcher (Mapillary / Local)
- [x] `ui/`: info panel (pano ID, capture date and time, heading, creator); always-visible attribution bar
- [x] Export button writes `equirect.jpg` and `meta.json` to `data/panos/<panoId>/` (Vite dev plugin; browser-download fallback); attribution kept in `meta.json`
- [x] Error states: missing token (setup banner), no panos nearby (toast plus coverage hint), rate limit, network
- [x] Unit tests: haversine, ENU, heading/yaw maths, link builder

**Files:** `frontend/src/{map,viewer,sources,ui,core}/*`, `frontend/vite.config.ts`
**Libraries/APIs:** three.js, `maplibre-gl`, OpenFreeMap, Mapillary Graph API + vector tiles
**Done when**
- The coverage layer shows panos; clicking a covered street loads the nearest pano (preview in about 2 s, then sharp)
- Dragging and zooming feel natural; the cone follows the view; arrows walk along sequences and across junctions
- Export, then switching to Local, reloads the pano offline
- With no token, the app shows clear setup steps
**Risks/fallback**
- Badly stitched or non-360° uploads: filter by 2:1 aspect ratio; hand-pick the demo route.

---

### Stage 2: Time travel, year switching and scrubbing (M)

**Goal:** At the same spot, list capture years, switch between them, and blend one year into another with a slider.

**Tasks**
- [x] `sources/history.ts`: one isolated function that finds panos within about 10–15 m from other sequences, groups them by year, and picks the closest per year
- [x] Year selector (available years only; clear "only one capture here" state); map highlights multi-year spots
- [x] Alignment: rotate by the SfM rotation (`computed_rotation`, Stage 1), then refine yaw with circular cross-correlation of horizon-band gradient profiles (in the browser)
- [x] Scrub slider (shader blend at aligned yaw) plus "wipe" mode (draggable split)
- [x] Info panel shows both dates while blending

**Files:** `frontend/src/sources/history.ts`, `frontend/src/core/align.ts`, `frontend/src/viewer/panoShader.ts` (blend + wipe), `frontend/src/ui/{timeline,wipeHandle}.ts`, `frontend/src/timeTravel.ts`, `frontend/src/map/multiYear.ts`
**Done when**
- At a multi-year spot, ≥2 years are listed; switching keeps the view direction; the slider blends with buildings aligned within a few degrees
**Risks/fallback**
- Position offsets between years cause ghosting: the wipe mode hides it; Stage 4 adds depth-aware reprojection.

---

### Stage 3: Real weather, sun position, cheap effects (M)

**Goal:** Show the real weather and sun at the exact capture time ("what was"), let users pick any conditions ("what if"), and render both with cheap effects.

**Tasks**
- [ ] `weather/openMeteo.ts`: archive client (hourly temperature, precipitation, cloud cover, weather code, visibility, wind) at the capture hour, with caching
- [ ] `weather/sun.ts`: suncalc at the capture time, converted to the pano's local yaw/elevation; sunrise, sunset, golden hour
- [ ] Two separate UI tabs: **Historical ("what was")** is read-only, with source cited; **Creative ("what if")** has presets (rain, fog, snow, night, golden hour, twilight), a time-of-day slider, and a prompt field (used in Stage 5)
- [ ] Viewer effects: fog (depth-based where `depth.png` exists, from Stage 4), rain/snow particles, colour grading for night/twilight/golden hour, sky gradient, sun marker
- [ ] Historical mode drives the effects from the weather code and sun altitude

**Files:** `frontend/src/weather/*`, `frontend/src/viewer/effects/*`, `frontend/src/ui/weatherPanel.ts`
**Libraries/APIs:** Open-Meteo archive, `suncalc`, three.js
**Done when**
- Historical mode shows real weather for the capture hour; the sun marker matches photo shadows on 3 panos
- Creative presets visibly change the scene; the two modes never mix values; everything works with no backend
**Risks/fallback**
- Wrong timezone in timestamps: a shadow sanity check plus a per-pano hour correction in `meta.json`.

---

### Stage 4: Backend skeleton, depth, smooth walking (L)

**Goal:** Stand up the backend on the Mac (MPS), compute panoramic depth, and replace hard jumps with crossfade and depth-warped transitions.

**Tasks**
- Backend
  - [x] FastAPI: `/health`, `/depth` (multipart: the image upload is part of the request), `/jobs` (status/progress/cancel; jobs are created by op routes such as `/depth`), `/jobs/{id}/result`, `/panos/{id}/depth.png`. *`/looks/{cacheKey}` moves to Stage 5, where looks exist*
  - [x] Single-worker job queue (one model on the GPU at a time) plus content-addressed cache keys (`depth.json` records them)
  - [x] **Panoramic depth:** Depth Anything V2 *Metric outdoor* (Base; Large via env) on 8 overlapping horizontal views plus up and down; per-view **log-scale** aligned on overlaps (shift was unstable); blended to equirect; 16-bit PNG. *Added: SegFormer sky mask (the model gives sky mid-range depth) and ground-plane calibration to a 2.2 m camera height (the model's scale was ~3.5× too far)*
  - [x] Timing decorator → `data/eval/timings.jsonl`
  - [x] Device selection `mps` → `cuda` → `cpu`; documented MPS quirks (`PYTORCH_ENABLE_MPS_FALLBACK=1` for unsupported ops)
  - [x] *Added:* `backend/scripts/precompute_depth.py` (demo route / ID list, resumable)
  - [ ] Optional `notebooks/colab_backend.ipynb` (cloudflared tunnel) for heavy batches *(not needed so far: depth is ~3–4 s per pano on the M3 Pro; revisit for Stage 5/6 batches)*
- Frontend
  - [x] `backend/client.ts`: health polling, online/offline badge, jobs (`BackendClient`, plus `depth/DepthProvider.ts`)
  - [x] `Transition` interface plus registry plus dropdown
  - [x] `CrossfadeTransition` *(done early in Stage 1, 380 ms; plus a proxy-scene `walk` transition)*
  - [x] **`DepthWarpTransition`:** depth-displaced sphere meshes in shared ENU coordinates from Mapillary SfM poses; the camera moves A to B; distance-weighted crossfade; stretched triangles at depth edges down-weighted; falls back to the **proxy warp** (better than a crossfade) when a pano has no depth
  - [ ] Optional browser depth (transformers.js + WebGPU) for a backend-free depth-warp *(skipped for now: depth already on disk is served by the dev plugin without the backend, which covers the offline demo)*

**Files:** `backend/api/*`, `backend/pipeline/{equirect,depth}.py`, `backend/eval/timing.py`, `frontend/src/{backend,transitions}/*`
**Libraries/models:** FastAPI, PyTorch (MPS), `transformers` Depth Anything V2, OpenCV, numpy, three.js
**Done when**
- `/depth` produces a seam-free depth map (debug view)
- Crossfade and depth-warp are selectable; depth-warp shows real parallax
- Killing the backend triggers a graceful fallback
**Risks/fallback**
- Pose errors: SfM poses plus a small depth-alignment refinement; shorten the warp if needed.

---

### Stage 5: ML relighting and stylization (L)

**Goal:** Turn a panorama plus a prompt (plus optional sun direction) into a relit or stylized panorama, running in the background with progress.

**Tasks**
- [ ] **Equirect strategy:** diffusion directly on the equirect (start at 1536×768, try 2048×1024 on 36 GB) with **horizontal circular padding** in UNet/VAE convs for a seamless left/right edge. Poles blended toward a low-strength pass on cube up/down faces. Fallback: cubemap faces with a shared seed and feathered overlaps
- [ ] **Stylization:** SD 1.5 img2img plus ControlNet Depth (plus optional lineart), fixed seed. Presets: watercolour, ukiyo-e, pixel art (plus palette quantise), film noir, oil painting, cyberpunk night. (SDXL is possible on 36 GB but about 3–4× slower; evaluate it as an upgrade once SD1.5 works)
- [ ] **Sun-aware relighting:** shading map `max(0, n·s)` from depth normals plus the suncalc direction (stretch: cast shadows via depth ray-marching), then **IC-Light** (SD1.5, background-conditioned) with the shading map as the initial light condition; sky handled separately with a sky mask
- [ ] Op params: prompt, preset, seed, strength, sun `{azimuth, elevation}`
- [ ] Frontend: prompt box plus presets; non-blocking progress chip (step N/M, ETA); before/after toggle; "use historical sun"; cache hits are instant
- [ ] MPS notes: fp16 UNet with fp32 VAE decode (avoids black images on MPS), attention slicing if memory is tight

**Files:** `backend/pipeline/{stylize,relight,shading,circular_pad,sky}.py`, `frontend/src/ui/{promptPanel,jobChip}.ts`
**Libraries/models:** `diffusers`, SD 1.5, ControlNet Depth/lineart, IC-Light, SegFormer (sky mask)
**Done when**
- A preset on a demo pano completes on the M3 Pro (target ≤ about 3 min at 1536×768; actual time recorded), with no visible seam behind the camera
- Two sun azimuths give visibly opposite shading that matches the sun marker
- The UI stays interactive during jobs; with the backend offline, the prompt panel is disabled with an explanation
**Risks/fallback**
- IC-Light weak on street scenes: fall back to depth-ControlNet img2img with the shading map composited into the init image.
- Too slow live: 1024×512 for live previews, full resolution in precompute.

---

### Stage 6: Temporal consistency and precomputed demo route (L)

**Goal:** Make looks stay stable while walking, and precompute preset looks along the demo route so the demo is instant and offline.

**Tasks**
- [ ] `data/routes/demo.json` (15–25 panos from the Stage 0 route), cached into `data/panos/`
- [ ] **Consistency layers** (each measured):
  1. Fixed seed plus the same prompt plus depth ControlNet (baseline)
  2. Key-pano style anchor via IP-Adapter
  3. **Warp-and-refine:** reproject the processed neighbour (depth plus SfM pose) as the img2img init at ≈0.35–0.5 strength; inpaint only disoccluded areas
  4. Colour lock: LAB statistics matching to the key pano
- [ ] `backend/scripts/precompute_route.py`: route × presets × layer, written to cache; **resumable**; can run overnight on the Mac (or be split with the teammate's M5: the script takes `--shard i/n`, then results are merged by copying `looks/`)
- [ ] Warp-error metric (for tuning)
- [ ] Frontend "demo route" mode: presets load from local files instantly; custom prompts are live when the backend is up

**Files:** `backend/pipeline/{consistency,reproject,ipadapter}.py`, `backend/scripts/precompute_route.py`, `backend/eval/warp_error.py`, `data/routes/demo.json`
**Done when**
- The route walk with a preset shows clearly less flicker than the baseline; warp error for layers 2–4 is below the baseline
- The full route plus all presets runs with no backend
**Risks/fallback**
- Total compute time: start with 4 presets × 20 panos; shard across the two Macs.

---

### Stage 7: Change highlighting (M)

**Goal:** Outline what changed between two years at the same spot.

**Tasks**
- [ ] Mask2Former trained on **Mapillary Vistas** (building, vegetation, bike-lane / lane-marking classes) on perspective views, merged to equirect
- [ ] Year alignment (yaw refinement plus depth reprojection)
- [ ] Per-class XOR, then morphology plus an area filter, ignoring transient classes (cars, people, sky); labelled change polygons
- [ ] Optional SAM 2 outline refinement
- [ ] Frontend "show changes" toggle: coloured contours, labels, legend
- [ ] Cached per (panoA, panoB); precomputed for demo spots

**Files:** `backend/pipeline/{segment,change}.py`, `frontend/src/viewer/changeOverlay.ts`
**Done when**
- A real change at a multi-year spot is outlined and labelled; parked cars and people are not flagged
**Risks/fallback**
- Parallax and seasonal false positives: higher thresholds; class-level region reporting.

---

### Stage 8: Evaluation and user study (M)

**Goal:** One script produces the report numbers, and a simple page collects ratings.

**Tasks**
- [ ] `backend/eval/run_eval.py --route data/routes/demo.json`:
  - **Temporal consistency:** masked L1 + LPIPS warp error between neighbours per layer (plus the original-image floor)
  - **Prompt adherence:** CLIP score on perspective crops vs the prompt (plus the original baseline) and zero-shot preset accuracy
  - **Speed:** per-step timings (mean/median/p95) per machine (M3 Pro vs M5)
- [ ] Outputs `data/eval/results.csv` and `results.md`
- [ ] **User study** (`frontend/study.html`): randomized before/after and A/B pairs, 1–5 ratings plus forced choice; anonymous; results POST to the backend or download as JSON; static build hostable on GitHub Pages; aggregation script to CSV
- [ ] README: run eval and the study

**Files:** `backend/eval/*`, `frontend/study.html`, `frontend/src/study/*`
**Libraries/models:** OpenCLIP, `lpips`, pandas
**Done when**
- One command regenerates the tables; a teammate completes the study in under 5 min, and their ratings appear in the CSV

---

### Stage 9: Extras and stretch goals (each M–L)

In suggested priority order:

1. **Fly-through video (M):** route × year × weather × style, rendered offline with depth-warp maths, then **FILM** interpolation, then ffmpeg MP4 (transition approach #3).
2. **Ambient audio (S):** CC0 loops crossfaded by weather and time of day (Web Audio).
3. **Narrated tour (M):** local LLM via Ollama writes short building notes, cached in `data/routes/notes.json` and labelled **"AI-generated, may be inaccurate"**; optional browser speech.
4. **3D Gaussian splatting (L, stretch):** a short stretch from 10–20 panos (perspective splits, COLMAP seeded with Mapillary poses, then training on the Mac via gsplat/OpenSplat), viewed in three.js as a free-walk mode.

---

## 3. Key risks and open questions

### Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Few multi-year 360° panos along a single route | Weaker time-travel demo | City choice by measured coverage; separate multi-year spots if needed |
| Variable Mapillary pano quality | Ugly frames | Hand-picked route; aspect-ratio filter |
| MPS gaps (unsupported ops, fp16 VAE issues) | Crashes or black images | `PYTORCH_ENABLE_MPS_FALLBACK=1`, fp32 VAE; Colab fallback notebook |
| Diffusion speed on Mac | Slow live prompts | Precompute presets overnight, shard across two Macs; low-res live previews |
| Timestamp timezone errors | Wrong sun/weather | Shadow check plus per-pano hour correction |
| IC-Light weak on street scenes | Poor relighting | SDEdit-style fallback with shading-map init |
| Pose errors | Ghosting in warps | SfM poses plus depth refinement; crossfade fallback |
| CC-BY-SA share-alike | Outputs inherit the licence | Attribution in UI, `meta.json`, report |

### Open questions

Previous questions are answered (see the decisions at the top and [HANDOFF.md](HANDOFF.md)). Remaining, non-blocking:

1. **Deadline:** when are the demo and report due? This sets how far down the stretch list we go.
2. ~~Cities~~: answered (default list; Helsinki chosen).

---

## 4. Minimum viable demo

**Essential:**
- **Stages 0–1:** map plus our viewer on Mapillary panos, walking, attribution, export
- **Stage 2:** year switching plus scrub slider at multi-year spots
- **Stage 3:** real weather and sun at the exact capture time plus cheap effects
- **Stage 4:** depth plus depth-warped walking
- **Stage 5:** stylization presets (relighting via the SDEdit fallback is acceptable)
- **Stage 6 (reduced):** precomputed route with seed lock, IP-Adapter, and colour lock
- **Stage 8 (reduced):** eval script and results tables

**Stretch, in priority order:** full IC-Light sun-aware relighting → warp-and-refine → change highlighting → user study → fly-through video → audio → narrated tour → Gaussian splatting.

**No-backend fallback demo:** Stages 0–4 with browser-side depth still give a time-travelling, weather-aware explorer with smooth depth-warped walking.
