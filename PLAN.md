# chronos-view-v2: Plan

## ▶ Start here (written 12-01)

- **Where we are:** walking is good (6c accepted). The Snow fix is **built in the viewer** (12-01): sharp photo facades, settled snow drawn from depth on the ground. It costs no extra quota and applies to every Snow look and tour. It was checked only with a stand-in look ([5b Open](#stage-5b-hosted-looks-three-presets)) because Cloudflare refused all calls on 12-01 (below).
- **Next:** make one real Snow look at stop 8 (`L` → Snow) and have the owner review it (HANDOFF step 7). If approved, remake the demo Snow tour.
- **Quota:** on 12-01 at 04:00 UTC, with 0 Neurons spent that day, Cloudflare answered *"you have used up your daily free allocation of 10,000 neurons"*. Its reset is not at 00:00 UTC, or another user shares the account. Check the account's usage page before planning tour runs.
- Depth for the 20 demo stops was rebuilt on 12-01 (calibrated).
- **Decide:** `data/routes/demo.json` lists Snow tours whose images were cleared. Remove those entries, or remake the tours.
- Then: review Rainy night and Cyberpunk, approve and tag 5b/6c, start Stage 7.

> **Status:** Stages 0–6b approved (tags `stage-0`…`stage-6b`). **6c** walking accepted by the owner (11-30). **Snow fix built in the viewer (12-01), waiting for a real look and the owner's review** (5b Open); it also decides how 6c's shared Snow tours look. Then 5b/6c approval and Stage 7. Live status, test steps and decisions: [HANDOFF.md](HANDOFF.md). Conventions: [CLAUDE.md](CLAUDE.md).

One stage at a time: at the end of each stage we stop, test by hand, and wait for a go-ahead.

## 1. Goal

A web app with a **2D map beside our own three.js 360° viewer**. Anywhere Mapillary has 360° imagery, users can:

- **walk** between panoramas with smooth, depth-warped transitions;
- **time-travel** between capture years at one spot (switch, blend, wipe) and see **what changed**;
- see the **real weather and sun** at capture time;
- **reimagine** the street with one of three looks (**Snow, Rainy night, Cyberpunk night**), on one pano or a whole tour that looks like one street.

Everything works without the backend except making new depth and looks, which fail soft with an explanation. The project grew out of the VibeWalk proposal (search, vibes, preview, tours, depth, multi-view consistency); React was not adopted (plain TS + three.js).

## 2. Ground rules

| Need | Choice | Notes |
|---|---|---|
| 360° imagery and 3D reconstruction | **Mapillary API v4** (Graph API, vector tiles, `sfm_cluster`) | Free token; CC-BY-SA 4.0, derivatives allowed with attribution |
| Map, place search | **MapLibre + OpenFreeMap**, **Nominatim** | No keys; Nominatim ≤ 1 req/s, search on Enter only |
| Weather, sun | **Open-Meteo archive**, `suncalc` | No key; CC BY 4.0 |
| Depth, sky, rider masks | Depth Anything V2, SegFormer (Hugging Face) | Run locally on MPS (also `cuda`/`cpu`) |
| Looks | **Cloudflare Workers AI** free tier, FLUX.2 [klein] 4B | 10,000 Neurons/day, no card; backend only. SD 1.5 + ControlNet kept as the offline fallback |
| Compute | Apple Silicon (M3 Pro 36 GB, teammate's M5) | Colab optional |

No paid or card-gated services, no Google Maps. Hand-off: `CLAUDE.md` (context and conventions), `HANDOFF.md` (status, tests, issues, decisions), this file (roadmap), `README.md` (setup), `HOW_IT_WORKS.md` (plain-language guide).

## 3. Architecture

| Part | Modules |
|---|---|
| **Frontend** (`frontend/`, Vite + TS + three.js) | `map/` (map, coverage, route line, search) · `viewer/` (sphere viewer, shaders, depth warp, looks) · `sources/` (`PanoSource`: Mapillary, Local; links, history) · `transitions/` (registry, walk motion, paths) · `depth/` · `weather/` · `looks/` · `tour/` · `ui/` · `backend/` (client, fails soft) · `core/` (geo, alignment, depth maps, errors) |
| **Backend** (`backend/`, Python 3.12 + FastAPI) | `api/` (routes, single-worker job queue, cache, depth/looks/tour services, calibration) · `pipeline/` (equirect, depth, rig, sfm + calibrate, hosted, stylize, consistency, appearance) · `eval/` · `scripts/` |
| **Data** (`data/`, gitignored except `routes/`) | `panos/<id>/` (equirect, meta.json, depth.png + depth_raw.png + depth.json, rig.png, looks/) · `routes/<id>.json` (stops + looks manifest; `demo.json` = Helsinki) · `eval/` (timings, tours, consistency, quota, sfm cache) |

Key interfaces: `PanoSource` (`findNearest`, fast `getMetadata`, background `getLinks`, `getEquirect`, `getHistory`), `Transition.frame(t) → {mix, travel, warp}`, typed errors in `core/errors.ts`. Mapillary use: small-bbox Graph queries, 2048 px preview then the original, links = sequence prev/next + best pano per direction sector, history = nearby panos of other years, `computed_rotation` for orientation.

## 4. Roadmap

| # | Stage | Status |
|---|---|---|
| 0 | Scaffold and coverage spike | ✅ approved |
| 1 | Street View foundation | ✅ approved |
| 2 | Time travel | ✅ approved |
| 3 | Weather and sun at capture time | ✅ approved (built after 4) |
| 4 | Backend, depth, smooth walking | ✅ approved |
| 5 | Looks (local ML) | ✅ approved |
| 5b | Hosted looks, three presets | built; Snow fix built (12-01), **owner review pending** |
| 6 | Tours | ✅ approved |
| 6b | Realism pass | ✅ approved |
| 6c | One shared street | built; walking accepted, shared looks wait on the Snow fix |
| 7 | Change highlighting | after 5b/6c |
| 8 | Evaluation and user study | |
| 9 | Extras | |

## 5. Stages

### Done (0–6b)

| Stage | What it gave | Result |
|---|---|---|
| **0 Scaffold** | Repo, docs, Vite/three.js and FastAPI skeletons; coverage spike over z14 tiles | Helsinki Market Square: 8 years at several spots; demo route of 20 stops ([SPIKE_RESULTS.md](SPIKE_RESULTS.md)) |
| **1 Foundation** | Map + coverage, click-to-load, viewer with A/B blend, nav arrows, Mapillary and Local sources, Export, error states | Preview in ~1.2 s, then full resolution streamed in strips |
| **2 Time travel** | Years per spot, year switch keeping the view, aligned blend and wipe, both photographers credited | Yaw alignment by gradient NCC: median error 0.4–0.9° |
| **3 Weather and sun** | Open-Meteo weather at the capture hour, local time, sun position and marker, per-sequence capture-time check against the visible sun | 2019 and 2023 found to be −3 h; no backend needed |
| **4 Depth and walking** | Job queue, panoramic depth (10 views, sky mask, 2.2 m ground scale), depth-warp walking with proxy fallback, depth view | ~3 s per pano; seam-free; 60 fps walking |
| **5 Looks (local)** | SD 1.5 + ControlNet on the whole equirect with wrap-around convolutions, relighting, Looks card, cache, Photo/Look | 65 s at 1536×768; replaced in the app by 5b |
| **6 Tours** | Place search, Follow street / Record my walk, tour job (resumable, stops published as they finish), warp-and-refine consistency, warp-error metric, demo route | Warp error 18.3 → 14.3 on 6 stops (local Snow) |
| **6b Realism** | Walking pace along Hermite curves, turn with the street, motion blur, rider mask (`rig.png`), depth blend with soft depth test, looks drawn over the photo (Strength, Photo detail, depth weather effects), weather presets per region, calmer UI (one card at a time, folds, years in the capture card) | 60 fps held walk (p95 16.7 ms) |

Not done from these stages, by decision: IC-Light (shading composite instead), IP-Adapter, browser depth, the Colab notebook, map waypoint clicks, body motion (built, removed at the owner's request).

### Stage 5b: Hosted looks, three presets

**Goal** (owner, 11-29): local looks are too slow and there are too many to get any right. Make looks with a hosted model through a free API, keep only **Snow, Rainy night, Cyberpunk night**, and make each one convincing.

**Built**
- [x] `pipeline/hosted.py`: `CloudflareEditor` (FLUX.2 [klein] 4B, multipart, inputs under 512 px, retries), `QuotaLedger` (Neurons per UTC day), typed `MissingCredentials` / `QuotaExceeded`; `hosted_look` joins the seam with a second call on the pano rolled by half. Instruction prompts in `PROMPTS` (`HOSTED_VERSION`).
- [x] `LookParams.engine = "hosted"` selects it (old local looks keep their keys and no longer show); `/health` reports the quota; `POST /looks` answers 503 without keys and 429 when the quota is used.
- [x] Cut: the other 7 presets, the prompt box, Light and Quality; per-preset Photo detail (Snow 0.3, Rainy night 0.25, Cyberpunk 0).
- [x] Spike (go): 8–22 s and ~115 Neurons a look (≈ 85 a day), no visible seam. Snow reads as an overcast winter day, Rainy night keeps the buildings with lit windows, Cyberpunk adds real neon signs instead of a tint. Prompt fixed so Snow no longer turns the market into snow banks with trees.
- [x] Viewer: glow on bright lights (Cyberpunk 1, Rainy night 0.45); snow flakes vary in size, drift in gusts and soften near the lens; fainter rain; the viewer's wet ground is off for hosted looks (the model paints its own); fog colour blurred ~45° and capped at 120 m (no hard sky edge); textures wrap at the equirect seam. 60 fps held (p95 16.7 ms).
- [x] Tours with hosted looks: through 6c's shared street (below).

- [x] Own job lane for hosted looks (`JobQueue` lanes: `gpu` and `light`), so a 10 s look never waits behind depth or a tour; tours still call `make()` inside their own job.
- [x] The Looks card says how many free looks are left today and why a new one can't be made (no keys; quota used up, with the reset time in local time) instead of failing on click.
- [x] Review sheet + CLIP check (`backend/eval/looks_sheet.py` → `data/eval/looks_sheet.jpg`): Cyberpunk and Rainy night must beat "daylight street with a tint", Snow must read as a photo, not a painting, and be snowier than the photo. Stop 8: 3/3 pass (Snow 0.90 photo / 0.91 snowy; Rainy night 1.00; Cyberpunk 0.88; photos ≤ 0.01 on the tint checks). The first Snow caption ("white paint on the ground") could not tell paint from snow and was replaced.
- Decided, not built: per-preset viewer defaults stay in the frontend (`LOOK_PRESETS`, `looks/effects.ts`) so they work offline, not in `GET /looks/presets`. (11-30's "no procedural snow cover" was reversed on 12-01 after the owner's feedback; see Open.)

**Open**
- [ ] **Snow quality** (owner, 11-30: "it doesn't look like snow, it just looks white; the snow on the ground and on the buildings isn't there; the picture looks poor quality").
  - *Why:* the model sees the whole pano at 496×240 (~1.4 px per degree) while the viewer shows ~19 px per degree, so the look is upscaled ~14×: facades come back soft and repainted, and the ground is flat white with no settled-snow detail (piles, edges, tracks, shading).
  - *Fix, in order (measure each on the review sheet, stops 3, 8, 14):*
    1. **More pixels per degree:** make the look from overlapping perspective views (e.g. 8 × 90°, each under 512 px, ~4× sharper), stitched back with feathered blends and the same seed and reference look so they agree. Costs ~4× the quota per look: weigh against fewer looks a day.
    2. **Keep the real buildings:** use the look only where snow settles (up-facing surfaces and the sky, from depth normals), and keep the photo with a cold, overcast grade on facades, so windows and signs stay sharp.
    3. **Snow that reads as snow:** shading from the ground's own relief and depth normals, a fine snow texture and sparkle, darker tyre tracks, softer edges and piles at kerbs and walls (in the look's prompt or as a viewer layer, whichever looks better).
    4. Check side by side with a real winter capture of Market Square (Mapillary, credited).
  - **Built 12-01 (viewer only, no extra quota; items 2 and 3):**
    - *Photo facades:* Snow starts at Photo detail 90%, so facades are the photo's own pixels on the look's overcast tones. Where the look is clearly brighter than that at ~0.7° (snow on a ledge or car, the grey sky, a lit window), its own pixels stay (`added` in `lookShader.panoColour`, all presets).
    - *Settled snow* (`settledSnow` in `lookShader.ts`, `LookEffects.snow`, uniform `uSnow`; part of Weather effects): on the ground (height from the calibrated depth, ±0.35–0.7 m, up-facing) and a 0.1–0.3 m drift at the foot of walls and cars. Brightness and tyre tracks come from the look, relief shading and grain from world-space noise (stays put while walking, sharp at any zoom), a trace of the paving, and rare sparkle. It is left out across depth jumps.
    - *Tried and dropped:* snow by normals on raised surfaces (car roofs, awnings) buried the cars in blocks that step with every depth texel (1024 px depth); the model's own snow stays there. A stronger paving trace read as grey painted cobbles.
    - *Checked* only with a stand-in look (the photo at 496 px, whitened ground, grey sky) in the real app, still and mid-step; shaders compile and no errors. No real look was made: Cloudflare refused every call on 12-01.
  - **Prompts v2 (12-01, `HOSTED_VERSION = hosted-v2`):** the prompts now leave out what the viewer adds itself (falling snow, rain streaks, haze, steam). They ask for snow only on horizontal surfaces with the walls unchanged, darker tyre tracks, calm clear air, and crisp, bright, saturated lights for the glow. Wording is positive ("just after the snowfall has stopped"), because "no falling snow" tends to add it. Not yet run: Cloudflare refused all calls on 12-01.
  - *Not done:* item 1 (tiled perspective views, ~4× quota per look) is left until the owner has seen 2 + 3, because the quota is tight. Item 4 (real winter capture) is not done either.
  - *Done when:* at stop 8, viewed at normal zoom, the facades are as sharp as the photo, the ground and roofs show textured settled snow, and the owner approves. Then remake the demo Snow tour (shared street).
- [ ] Owner's review of the three looks on demo stops 3, 8 and 14 (`python -m backend.eval.looks_sheet --make` makes the missing ones); loop prompts and viewer defaults until approved.
- [ ] Demo-route looks for Rainy night and Cyberpunk in shared-street mode (Snow is done). Tried 11-30: Cloudflare refused with its daily limit while our ledger showed 6,296 of 10,000, so the ledger undercounts (reference images or Cloudflare's rounding); run after 00:00 UTC, one preset a day.

**Done when:** each preset is made in ≤ 20 s with no seam and keeps the buildings, signs and lamp post; the owner approves all three; no keys / no network / empty quota fail soft; attribution (Mapillary + model) is on screen and in every look `.json`.

### Stage 6c: One shared street

**Goal** (owner, 11-29): neighbouring panos look unrelated once a look is on, and walking shows objects popping and fading. Both had one cause: **every pano was its own little world**, with its own depth and its own look. Fix: shared geometry, and one look for the street.

**Measurement** (`backend/eval/walk_consistency.py`): each walking step is rendered from its midpoint through both panos' depth; distinct corners are tracked from one render to the other (forward–backward checked). **Doubling** = their median shift (what a fade shows as a ghost), **pop area** = share shifted by more than 1°, **slide** = how far surfaces move because the two depths disagree. Dense optical flow and a per-pixel depth gap were tried and dropped (both overstated the cobblestone ground).

**A. Shared geometry: done**
- [x] **Mapillary's reconstruction** (`pipeline/sfm.py`, spike `scripts/spike_sfm.py`): every demo stop has an `sfm_cluster` (~32k 3D points per cluster). Our poses already are its poses (0.0° rotation difference, centres within 0.1 m), and its points line up with the photos, but our depth put surfaces ~1.5× too close in that frame: parallax of the wrong size.
- [x] **Calibrated depth** (`pipeline/calibrate.py`, `api/calibration.py`): per pano, a robust fit of log(point distance / our depth) as a function of our depth and direction, plus a ground prior and a local field from the point residuals. Points are filtered (rig, far below the ground, hidden behind nearer surfaces). The depth job does it automatically and keeps `depth_raw.png`; `precompute_depth --calibrate` upgrades stored depth.
- Tried and not adopted: fusing neighbours' depth (they agreed twice as well but the doubling didn't drop), the reconstruction's exact positions (same result), so no fused mesh, `geometry` warp mode or pose refinement.

| Demo route, 19 steps | Doubling | Facades/poles | Ground | Pop area | Slide |
|---|---|---|---|---|---|
| Raw depth | 3.94° | 3.59° | 8.12° | 86% | 6.80° |
| **Calibrated** | **0.75°** (−81%) | **0.75°** | **0.82°** | **29%** (−66%) | **1.42°** |

**B. Shared looks: done** (`pipeline/appearance.py`, `TourService.run_shared`, consistency `shared`, the Tour card default)
- [x] **Keyframes:** every 4th stop and the last get a hosted look; each later keyframe is shown the street's look so far (baked into its view) as a reference image, and colour-locked to the first.
- [x] **Bake each stop:** keyframe looks are carried into the stop through the calibrated depth. A surface takes the look of the keyframe that sees it closest, which depends only on where the surface and keyframes are, so the same building gets the same pixels at every stop. Sky comes from the first keyframe. Keyframes' rider areas are never carried.
- [x] **Own look where keyframes can't help:** where a keyframe saw a surface from more than ~2× farther than the stop (the near ground, thin poles) or not at all, the stop's own look shows, made with the shared view as its reference so its style matches.
- [x] Baked looks are normal look files (viewer, sliders, cache and manifest unchanged), with the keyframes and owners recorded.
- Tried first and dropped: baking stops *only* from keyframes (one call per keyframe): far surfaces matched perfectly, but the near ground was smeared into streaks, keyframes' riders were painted onto the street, and thin objects showed the plain photo.
- Not built: the Looks card building a shared street around a single pano (tours cover it), a mesh-based appearance map, Gaussian splatting (A left no ghosting that would need them).

| Demo route, Snow, 20 stops | Warp error | API calls | Time |
|---|---|---|---|
| Plain photos (floor: real differences between captures) | 9.6 | – | – |
| Independent (each stop on its own) | 12.79 | 40 | 215 s |
| Keyframes only (first try, dropped) | 4.81 | 12 | 120 s |
| **Shared street (adopted)** | **5.17** | 40 (12 keyframe + 28 own) | 175 s with keyframes cached |

Side by side, the shared tour keeps the same bare trees, buildings, parked cars and grey sky at every stop, where the independent one adds and removes trees and reshapes the market side. Left: a few mid-distance things seen at a slant still stretch (a red car streak, a teal roof patch), and a lamp post right beside the camera can look semi-transparent.

**Done when:** walking doubling and pop area ≥ 40% below baseline (**met**: −81% / −66%; owner: walking "good for now", 11-30); neighbouring stops of a shared Snow tour look like one snowy street, with warp error well below the independent tour's; walking still holds 60 fps (no viewer code changed); everything fails soft to raw depth and independent looks. Shared tours are judged again after the Snow fix.

### Stage 7: Change highlighting

Outline what changed between two years at one spot: Mask2Former (Mapillary Vistas) on perspective views merged to the equirect; align years with Compare's depth re-projection; per-class XOR, morphology and an area filter, ignoring cars, people and sky; optional SAM 2 outlines; a "Show changes" toggle with labels; cached per pair. **Done when** a real change is outlined and labelled at a multi-year spot and parked cars and people are not flagged.

### Stage 8: Evaluation and user study

`backend/eval/run_eval.py` regenerates the report tables: walking doubling (`walk_consistency`), tour warp error per consistency mode with the photo floor, CLIP prompt adherence, timings. A static study page (randomised before/after and A/B pairs, 1–5 ratings) whose answers aggregate to CSV. **Done when** one command regenerates the tables and a teammate finishes the study in under 5 minutes.

### Stage 9: Extras (priority order)

1. Fly-through video: a route rendered offline with depth warp + FILM interpolation → MP4.
2. Ambient audio: CC0 loops by weather and time of day.
3. Narrated tour: Ollama notes per stop, labelled AI-generated.
4. Free walking: WASD along the street, rendering from the nearest 2–3 panos.

## 6. Risks and open questions

| Risk | Mitigation |
|---|---|
| Sparse multi-year coverage | City chosen by measurement |
| No Mapillary reconstruction somewhere | Depth falls back to the 2.2 m ground scale |
| Free look quota (≈ 85 looks/day) | Cache everything; precompute the demo over several days; one call per tour stop |
| Hosted API changes or disappears | Stored looks keep working; local SD loop and Colab as fallbacks |
| MPS gaps | `PYTORCH_ENABLE_MPS_FALLBACK=1`, CPU fallback |
| CC-BY-SA share-alike | Attribution on screen, in `meta.json` and in every look |

**Open:** the demo/report deadline (how far down Stage 9 we go); the tour stop cap (10 vs 25, set by the quota); whether free-text prompts come back.
