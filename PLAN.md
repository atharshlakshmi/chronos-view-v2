# chronos-view-v2: Plan

## 1. Goal

A web app with a **2D map beside our own three.js 360° viewer**. Anywhere Mapillary has 360° imagery, users can:

- **walk** between panoramas with smooth, depth-warped transitions;
- **time-travel** between capture years at one spot (switch, blend, wipe) and see **what changed**;
- see the **real weather and sun** at capture time;
- **reimagine** the street with a look: ten presets (weather and light: **Snow, Rainy night, Cyberpunk night, Sunlight, Autumn, Film noir**; painted: **Watercolour, Oil painting, Ukiyo-e, Pixel art**) or one you describe, on one pano, or with a preset on a whole tour that looks like one street.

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

No paid or card-gated services, no Google Maps. **One stage at a time:** at the end of each stage we stop, test by hand, and wait for a go-ahead. Hand-off: `CLAUDE.md` (context and conventions), `HANDOFF.md` (status, tests, issues, decisions), this file (roadmap), `README.md` (setup), `HOW_IT_WORKS.md` (plain-language guide).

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
| 5b | Hosted looks, three presets | built; Snow put on the actual photo (12-01), **owner review pending** |
| 5c | Viewer effects from the `test` branch (instant grade, fog without depth, dynamic resolution) | built (12-01), **owner review pending** |
| 5d | More looks (seven presets back) and your own look | built 12-01, **owner review pending** |
| 6 | Tours | ✅ approved |
| 6b | Realism pass | ✅ approved |
| 6c | One shared street | built; walking accepted (11-30); shared Snow tour to be remade after the Snow review |
| 6d | Consistent looks while walking (borrowed looks, a neighbour as reference, look carried across steps) | built 12-01, **owner review pending** |
| 6e | The street under the rider (the photographer removed from the bottom of each pano) | built 12-01, **owner review pending** |
| 7 | Change highlighting | after 5b/5c/5d/6c/6d/6e approval (then tag `stage-5b` … `stage-6e`) |
| 8 | Evaluation and user study | |
| 9 | Extras | |

## 5. Stages

> **Demo route (12-01):** 10 stops, every panorama of the sequence, 3.0–3.1 m apart (~28 m from the same start); it was 20 stops over ~101 m with half the steps 6 m. Results below that name stop numbers were measured on the old route (IDs in [SPIKE_RESULTS.md](SPIKE_RESULTS.md)). Walking on the new route: doubling 0.43°, pop area 7.6% (old route 0.75°, 29%).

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
- Decided, not built: per-preset viewer defaults stay in the frontend (`LOOK_PRESETS`, `looks/effects.ts`) so they work offline, not in `GET /looks/presets`. No procedural snow cover in the viewer (tried 12-01, rejected by the owner).

**Open**
- [ ] **Snow quality** (owner, 11-30: "it doesn't look like snow, it just looks white; the snow on the ground and on the buildings isn't there; the picture looks poor quality").
  - *Why:* the model sees the whole pano at 496×240 (~1.4 px per degree) while the viewer shows ~19 px per degree, so the look is upscaled ~14×: facades come back soft and repainted, and the ground is flat white with no settled-snow detail (piles, edges, tracks, shading).
  - *Fix, in order (measure each on the review sheet, stops 2, 5, 8):*
    1. **More pixels per degree:** make the look from overlapping perspective views (e.g. 8 × 90°, each under 512 px, ~4× sharper), stitched back with feathered blends and the same seed and reference look so they agree. Costs ~4× the quota per look: weigh against fewer looks a day.
    2. **Keep the real buildings:** use the look only where snow settles (up-facing surfaces and the sky, from depth normals), and keep the photo with a cold, overcast grade on facades, so windows and signs stay sharp.
    3. **Snow that reads as snow:** shading from the ground's own relief and depth normals, a fine snow texture and sparkle, darker tyre tracks, softer edges and piles at kerbs and walls (in the look's prompt or as a viewer layer, whichever looks better).
    4. Check side by side with a real winter capture of Market Square (Mapillary, credited).
  - **Tried 12-01 and reverted:** a viewer layer (sharp photo facades at Photo detail 90%, plus settled snow drawn from depth on the ground). The owner said it looked bad: keep the falling snow, and take the snow from the model.
  - **Prompts v3 (12-01, `HOSTED_VERSION = hosted-v3`):** all presets leave out what the viewer adds (falling snow, rain streaks, haze, steam), because baked in at 496 px those smear and double up. Snow now asks for deep, uneven, trampled snow with grey tyre ruts, slush, footprints and banks along the kerbs and walls, white caps on roofs, ledges, sills, car tops, lamp posts and branches, and walls in their own colours. The night looks ask for crisp, bright, saturated lights for the glow. Not run yet: Cloudflare refused all calls on 12-01.
  - **Snow on the actual photo (12-01; owner: no overlay, the snow on the photo, the city the same as the original):** `pipeline/snow.py` via `LooksService.finish_on_photo` (single looks; shared tours finish the baked stop). The upload is decoded at up to 4096 px.
    - The photo's own pixels are recoloured to the look's light at ~3°.
    - The model's picture is registered to the photo first (affine ECC on edges): measured on real looks it comes back squashed ~4% and shifted ~5% of the height, which doubled crosswalks and left a ragged band at the horizon.
    - The model's snow is used only where it painted snow and, with depth, on up-facing surfaces or at ground height, so posts, bollards and walls stay the photo. The mask is snapped to the photo's edges (guided filter).
    - The sky is the look's colour only (its detail floated as blobs above the real skyline).
    - Input is exactly 2:1 (480×240) and the prompt no longer asks for footprints (they came out giant near the camera); `HOSTED_VERSION` is `hosted-v5`.
    - The model's picture is kept as `<key>.model.jpg`; `scripts/refinish_snow.py` redoes the finish without a call. Strength and Photo detail were removed, then put back on the owner's request (Looks → Options; a look starts whole).
    - **Holes beside objects (v5):** the street showed through around a bollard where the model drew it off and too big; `fill_holes` gives those holes the model's nearby snow where the photo looks like the street. Left: a faint brown smudge where the model's bollard sat, beside the real one.
    - Remaining: the model's snow on cars right beside the camera can smear.
  - *Not done:* item 1 (tiled perspective views, ~4× quota per look) is left until the owner has seen 2 + 3, because the quota is tight. Item 4 (real winter capture) is not done either.
  - **Next:** the owner reviews Snow at demo stop 5 (already made and re-finished, no quota; HANDOFF step 7). To change the composite, edit `pipeline/snow.py` and run `python -m backend.scripts.refinish_snow` to redo stored Snow looks from their `<key>.model.jpg` (no calls). If approved, remake the demo Snow tour (6c Open).
  - *Done when:* at demo stop 5, viewed at normal zoom, the facades are as sharp as the photo, the ground and roofs show textured settled snow, and the owner approves. Then remake the demo Snow tour (shared street).
- [ ] Owner's review of the three looks on demo stops 2, 5 and 8 (`python -m backend.eval.looks_sheet --make` makes the missing ones); loop prompts and viewer defaults until approved. Rainy night and Cyberpunk are reviewed after Snow; then 5b is approved and tagged.
- [ ] Demo-route looks for Rainy night and Cyberpunk in shared-street mode (Snow is done). Tried 11-30: Cloudflare refused with its daily limit while our ledger showed 6,296 of 10,000, so the ledger undercounts (reference images or Cloudflare's rounding); run after 00:00 UTC, one preset a day.

**Done when:** each preset is made in ≤ 20 s with no seam and keeps the buildings, signs and lamp post; the owner approves all three; no keys / no network / empty quota fail soft; attribution (Mapillary + model) is on screen and in every look `.json`.

### Stage 5c: Viewer effects from the `test` branch

**Built 12-01:** the grade (`uAtmo`, `uAtmoTint`, `uAtmoSky`; values in `looks/effects.ts`, untuned), fog without depth, rain ≥ 1.5 px, dynamic resolution (`viewer.frameMs`, `viewer.pixelRatio`), the overlay (`?debug`, `ui/frameStats.ts`) and `scripts/visual_check.py` (system Chrome over the DevTools protocol with the venv's `websockets`, not playwright; it never clicks Make). Photo (`B`) shows the original with no grade. Checked headless at stop 8: Rainy night's grade with the backend off ("showing a light version"), mid-step, no console errors. Not done: tuning the grade against approved looks; the owner's review.

**Source:** teammate's branch `origin/test` (4 commits from 11-29, forked at `136630c`, before 5b). It was written for the local SD looks, so it is not merged; the ideas below are the ones that still fit the hosted three-preset app, ported by hand. Code to crib from: `git diff main...origin/test -- frontend/src/looks/effects.ts frontend/src/viewer/lookShader.ts frontend/src/viewer/PanoViewer.ts frontend/src/viewer/particles.ts`.

**Goal:** a look's mood appears the moment a preset is picked, even when Cloudflare can't make one (no keys, quota used up, offline), and walking holds 60 fps on slower machines.

- [x] **Instant grade while the look is made** (`uAtmo*` in `lookShader.ts`, eased in by `PanoViewer.stepAtmosphere`): per-preset saturation, brightness and tint, and the sky (where depth says sky) moved towards an overcast or night tone; falling snow/rain and fog show with it. When the hosted look arrives it fades in over the grade and the grade fades out underneath (`gradeW = uAtmo.x · (1 − k)`), so nothing jumps. Values per preset in `looks/effects.ts` (`sat`, `bright`, `tint`, `sky`, `skyColour`), tuned against the approved hosted looks so the hand-over matches. Starting values from the branch: Snow sat 0.5 / bright 1.12 / cool tint / sky 0.9 grey; Rainy night sat 0.55 / bright 0.3 / blue tint / night sky; Cyberpunk sat 1.3 / bright 0.35 / magenta tint / violet night sky.
  - **Leave out** the branch's procedural snow cover (`uSnow`) and its wet ground: the owner rejected a viewer snow layer on 12-01, and the hosted looks paint their own wet streets.
  - **Fail-soft:** when the Looks card says no look can be made (no keys, quota used, backend off), the grade stays on as the preset's "light" version, labelled as such in the status line, instead of showing nothing.
  - **Convention change** (owner asked for 5c on 12-01): weather effects no longer exist only with a look; the grade draws on the plain photo while a preset is picked and shown. CLAUDE.md (Looks) and HOW_IT_WORKS.md are updated.
- [x] **Fog without depth:** panos with no depth yet get haze thickening towards the horizon (`airColour`, from the photo at a low mip) instead of no fog at all; sky replacement still needs depth.
- [x] **Rain streaks never thinner than ~1.5 px** (`particles.ts`: pass `gl_PointSize` as `vSize`, width `max(0.06, 1.6 / vSize)`, fade far ones): far streaks fade instead of flickering below a pixel.
- [x] **Dynamic resolution** (`PanoViewer.adaptResolution`): while animating, a smoothed frame time > 24 ms lowers the pixel ratio in 0.25 steps (floor 0.75); 90 fast frames (< 15 ms) raise it back to `min(devicePixelRatio, 2)`. Expose `viewer.frameMs`.
- [x] **Frame-time overlay** (debug, in ⚙ → Walking options or `?debug`): shows `viewer.frameMs` and the current pixel ratio, for the 60 fps checks in every stage.
- [x] **Headless visual checks** (tooling, not a project dependency): `scripts/visual_check.py` drives the system Chrome (`--use-angle=metal`) over the DevTools protocol, opens `#src=mapillary&pano=<id>`, picks a preset and saves screenshots; it never clicks Make. Useful for the 5b review sheet (viewer side: particles, glow, fog) and Stage 8. Noted in CLAUDE.md.

Not taken from the branch: painterly style prompts, per-preset negative prompts, Quick as the default size and style-model warm-up at start (those presets, the Quality control and SD as the main engine are gone since 5b; warm-up could return only if the local SD fallback is used again); the snow cover and puddle fixes (layers since removed); larger/more snowflakes (5b reworked the flakes). The branch's unbuilt ideas: a time-of-day slider goes to Stage 9 (item 5); tile-based upscaling is 5b Open item 1; IP-Adapter was already rejected.

**Done when:** picking each preset changes the street within one frame with or without the backend; the hosted look fades in with no brightness jump at stops 2, 5 and 8; a pano without depth shows fog; walking with Rainy night holds 60 fps at 1440×860, and the overlay shows the pixel ratio dropping and recovering under a throttled GPU (DevTools CPU 4× slowdown); the owner approves the grade.

### Stage 5d: More looks and your own look

5b cut the Looks card to three presets (Snow, Rainy night, Cyberpunk night) and removed the prompt box. Bring them back on the hosted engine (FLUX.2 [klein] on Workers AI), within the free quota.

- [x] **Removed presets, all seven back:** Sunlight, Autumn, Film noir, Watercolour, Oil painting, Ukiyo-e, Pixel art (chips after the first three; drop any by deleting it from `LOOK_PRESETS`, `stylize.PRESETS` and `hosted.PROMPTS`).
  - Instruction prompts in `hosted.PROMPTS`. `HOSTED_VERSION` not bumped: no existing prompt changed, and a bump would orphan every stored look and demo tour.
  - `LOOK_PRESETS`, viewer effects in `looks/effects.ts` (Sunlight and Autumn grades from the `test` branch; Film noir a dark colourless night with glow; Autumn is a weather preset with `regions`, as in `stylize.default_scope`), review-sheet checks (`eval/looks_sheet.py`, new `--presets`).
  - Painterly (Watercolour, Oil painting, Ukiyo-e, Pixel art, or painting words in a typed look; `isArtistic`): prompts ask for real strokes, washes or flat colour and say "not a photograph"; Photo detail is 0 whatever the slider says (`effectiveDetail`; the slider is disabled); no weather effects or grade.
- [x] **Your own look:** a box under the chips (Enter or **Make**), sent as `LookParams.prompt` with `engine: "hosted"` (the backend no longer requires a preset). `hosted.prompt_for` wraps it in the keep-the-street instruction. The model paints the air it asks for (a "foggy autumn morning" came back foggy even with "calm clear air" in the wrapper, so that phrase was dropped), so the viewer adds no fog or wet ground to typed looks, only falling snow or rain and glow from the words. Trimmed, capped at 300 characters; part of the cache key; the status line names it in quotes, shortened.
- [x] **Quota:** typed looks count like presets in "looks left today". Tours take presets only (`tourable`: a typed look in the Looks card doesn't offer a tour).
- [x] UI: ten chips wrap in the card; the prompt box sits under them with Make. Checked at 1440×860 and 390×800 (headless Chrome, `scripts/visual_check.py` now knows all presets).
- [x] Docs: Goal, CLAUDE.md (Looks), HOW_IT_WORKS.md, HANDOFF.md.

**Results (stop 8 of the old 20-stop route, 12-01; those looks were cleared):** all seven made in ~8–20 s each; CLIP review 7/7 (Sunlight 0.99, Autumn 0.91, Film noir 0.84, Watercolour 0.85, Oil painting 0.84, Ukiyo-e 0.81, Pixel art 0.68). The first painterly captions ("a photo with a painterly filter") failed clear paintings, because CLIP can't separate that wording from a painting, so they compare with "a photo". By eye: every street keeps its layout and buildings; Autumn **added autumn trees** at the left edge despite "do not add new trees"; Sunlight replaced the clouds with an almost clear sky; Pixel art's pixels are soft once stretched over 360°. Typed "a foggy autumn morning": foggy, street kept, 8 s.

**Open:**
- [ ] Owner's review of the seven at demo stops 2, 5 and 8 (`python -m backend.eval.looks_sheet --presets sunlight autumn film-noir watercolour oil-painting ukiyo-e pixel-art --make`, ~19 looks; Watercolour exists at stops 2 and 5); decide which presets stay.
- [ ] Autumn: stop the added trees (prompt change → bump `HOSTED_VERSION`, or keep as is).
- [ ] Not tried by hand in the app yet: fail-soft with no keys, empty quota or backend off for typed looks (the code path is the presets').

**Done when:** each restored preset passes the review sheet at stops 2, 5 and 8 and the owner approves it; a typed prompt (e.g. "foggy autumn morning") makes a look that keeps the street, with matching viewer effects; no keys, empty quota and backend off all fail soft.

### Stage 6c: One shared street

**Goal** (owner, 11-29): neighbouring panos look unrelated once a look is on, and walking shows objects popping and fading. Both had one cause: **every pano was its own little world**, with its own depth and its own look. Fix: shared geometry, and one look for the street.

**Measurement** (`backend/eval/walk_consistency.py`): each walking step is rendered from its midpoint through both panos' depth; distinct corners are tracked from one render to the other (forward–backward checked). **Doubling** = their median shift (what a fade shows as a ghost), **pop area** = share shifted by more than 1°, **slide** = how far surfaces move because the two depths disagree. Dense optical flow and a per-pixel depth gap were tried and dropped (both overstated the cobblestone ground).

**A. Shared geometry: done**
- [x] **Mapillary's reconstruction** (`pipeline/sfm.py`, spike `scripts/spike_sfm.py`): every demo stop has an `sfm_cluster` (~32k 3D points per cluster). Our poses already are its poses (0.0° rotation difference, centres within 0.1 m), and its points line up with the photos, but our depth put surfaces ~1.5× too close in that frame: parallax of the wrong size.
- [x] **Calibrated depth** (`pipeline/calibrate.py`, `api/calibration.py`): per pano, a robust fit of log(point distance / our depth) as a function of our depth and direction, plus a ground prior and a local field from the point residuals. Points are filtered (rig, far below the ground, hidden behind nearer surfaces). The depth job does it automatically and keeps `depth_raw.png`; `precompute_depth --calibrate` upgrades stored depth.
- [x] Demo depth rebuilt and calibrated for all 20 stops on 12-01, after the 11-30 data clear (`precompute_depth --demo-route`).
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

**Open**
- [ ] Remake the demo Snow tour (shared street, then independent for comparison) once Snow is approved; with the photo finish, each baked stop is put on the photo too (`APPEARANCE_VERSION` appearance-v3).
- [ ] **Decide:** `data/routes/demo.json` still lists the Snow tours whose images were cleared on 11-30 (the Tour card says they're made, but stops show the photo). Remove those entries, or remake the tours.

**Done when:** walking doubling and pop area ≥ 40% below baseline (**met**: −81% / −66%; owner: walking "good for now", 11-30); neighbouring stops of a shared Snow tour look like one snowy street, with warp error well below the independent tour's; walking still holds 60 fps (no viewer code changed); everything fails soft to raw depth and independent looks. Shared tours are judged again after the Snow fix.

### Stage 6d: Consistent looks while walking

**Problem:** outside a tour every pano's look was made on its own, so neighbours disagreed (different snow patches, sky, strokes, lit windows), and walking showed a swap mid-step. Walking from a styled pano into one without a look dropped back to the photo or the light grade. Tours already solved this with the shared street (6c B); this task brings the same ideas to free walking, measured first.

**Built:**
- [x] **1. Measure it** (`backend/eval/walk_consistency.py --looks PRESET --kind independent|neighbour|borrowed|any [--keys STOP:KEY …]`, log `data/eval/look_consistency.jsonl`): both panos' stored looks rendered from the step's midpoint through their depth; **lookL1** = mean |RGB| difference where both see the surface (what the crossfade shows), changeShare (> 40), sky / ground split, photoL1 (the photos' own difference) and editL1 (look minus its photo; misleading once a look carries a neighbour's pixels, so lookL1 is the main number).
- [x] **2. Borrowed looks** (`api/neighbours.py` `NeighbourLooks.borrow`, `POST /looks/borrow`): a pano without a look gets one baked from styled neighbours of the same look within 30 m (`appearance.bake`, oldest source first so it gives the sky; near ground trusted further than in tours, `BORROW_MAG` 4–8×, since there is no own look to fill in; refused when they saw < 30%). Snow is finished on this pano's photo, but up-facing surfaces the neighbours saw keep their finished snow (`snow_on_photo(trusted=…)`). Saved as a normal look with `consistency: "borrowed"`; a look made for the pano always wins (`params.ts` `lookRank`). The app asks ~1.5 s after arriving, for the pano and its two nearest links (`LooksController.onArrive`), so walking on shows it; the card says "taken from the looks nearby" and offers **Make it here**.
- [x] **3. Neighbour as reference** (`NeighbourLooks.make_with_reference`; `POST /looks` with `at` + `reference`): **Make it here** next to a styled pano shows the model that look carried into this view (`REFERENCE_HINT`), colour-locks to it (0.5) and takes its sky where it saw the sky. `consistency: "neighbour"`, `anchor` = the reference's key. Falls back to a plain look when the reference can't be used.
- [x] **4. Carry the old look across the step** (`viewer/carryShader.ts`, `PanoViewer.setupStepCarry` / `stepLookCarry`): walking look → look, the next pano's depth mesh shows the previous pano's look wherever that pano's depth agrees (rig never carried); after arrival the carried look fades out over 1.1 s, newly seen surfaces showing the own look at once. Chained steps keep fading the carry from the step before. `viewer.carryLooks = false` for A/B. Look → photo keeps the plain crossfade (the carry left hard-edged photo patches there).
- [x] **5. One sky per area:** borrowed looks take the oldest neighbour's sky; looks made with a reference take the reference's. (Not in the viewer itself: items 2–4 already brought the sky difference to ~1.5.)
- [x] **6. Colour matching per region: measured, not built.** Per region (sky, ground, rest) the mean colour shift between neighbouring looks is mostly 0–7 against a per-pixel difference of 12–46: what's left is texture and snow layout, which a colour match can't fix.
- [x] **7. Weather that doesn't jump:** falling snow and rain were placed relative to the viewer's frame, which re-centres on each new pano, so every flake jumped by the step (3–6 m) at arrival; they now live in absolute world space (`particles.ts` `uOrigin`). Fog has no state to restart.

**Results (stops 1–8 of the old 20-stop route, 12-01; 7 steps of 3–6 m; numbers = look change per step, 0–255):**

| | Snow lookL1 | changeShare | sky | Watercolour lookL1 | changeShare | sky |
|---|---|---|---|---|---|---|
| Independent looks | 17.7 | 11.9% | 7.5 | 16.3 | 11.3% | 6.4 |
| Reference chain (each stop with the previous as reference) | 13.1 (−26%) | 9.4% | 2.0 | – | – | – |
| Borrowed between independent keyframes 1, 5, 8 | 13.2 (−25%) | 9.4% | 3.0 | – | – | – |
| **App flow:** 1 on its own, 5 and 8 with a reference, borrowed between | **11.7 (−34%)** | 8.5% | 1.5 | **7.6 (−53%)** | 3.8% | 1.4 |
| Photos alone (floor for Snow's buildings) | 15.9 | | | 15.9 | | |

- Watercolour meets the −40% goal; Snow reaches −34%: its buildings and cars are each pano's own photo by design, and those photos differ by 15.9 on their own.
- The carry is not in these numbers (it changes *when* the difference shows, not how big it is). In headless Chrome, walking stop 3 → 2 with Snow: with the carry one set of tyre tracks moves with the street mid-step; without it two sets cross-fade. 60 fps held walking with Snow (median 16.7 ms, p95 16.8 ms, one 50 ms frame in 4 s).
- Borrowed looks take ~3 s each, no quota; 0.72–0.86 of the view comes from the neighbours on the demo route.
- Cost of the experiment: 26 hosted looks (Snow 7 independent + 2 keyframes + 7 chain; Watercolour 8 + 2); Cloudflare then refused calls for the day.

**Open:**
- [ ] Owner walks it (HANDOFF steps 21–25) and approves.
- [ ] Borrowed near ground is stretched from a neighbour's distant view (streaks in painted styles); tune `BORROW_MAG` or fill it with the light grade by eye.
- [ ] Borrowed looks are made once; a newer real look nearby doesn't remake them.
- [ ] Later, only if needed: make the look ahead while walking (quota: at most two panos ahead); one styled surface for the whole street (the 6c "not built" mesh or appearance map).

**Done when:** on demo stops 1–8 (of the old 20-stop route) with Snow and one painted preset, the per-step look difference falls at least 40% below independent looks (**met for Watercolour, −53%; Snow −34%, limited by its photo buildings**); walking into a pano with no look shows a borrowed look rather than the photo (**yes, made in the background**); no extra model calls for borrowed looks (**yes**); walking still holds 60 fps (**yes, headless**); the owner approves by walking it.

### Stage 6e: The street under the rider

**Goal** (owner, 12-01): the person who took the photos shouldn't be seen at the bottom of the screen. The demo photos were taken by a cyclist with the camera above their head; `rig.png` marked them (32° below the horizon down at stop 0), but the viewer only blurred a fixed band 54° down when standing still, so looking down showed the rider.

- [x] **From the neighbours' photos** (`pipeline/nadir.py`, `NeighbourLooks.clean_nadir`, `POST /nadir`, `GET /panos/<id>/nadir.png`): the rider's area gets the depth of the ground at the camera's height (measured on this pano's depth around the rider: 1.89–2.06 m on the demo stops); each neighbour (≤ 12 m, with depth) is carried onto that ground where nothing nearer blocked its view and never from its own rider; per pixel the nearest neighbour wins, colour-matched by a smooth local gain measured on the ground around the rider; what none saw is inpainted (Telea, quarter size). Saved as RGBA rows from v = 0.55 down (2048 wide, ~0.9 MB), ~1 s per pano, made once.
- [x] **In the viewer** (`depth/nadirPatches.ts`, `viewer.setNadir`, `lookShader.ts` `photoAt`): the patch replaces the photo under the rider, standing still and walking (both depth meshes); the old blur stays as the fallback. The app asks ~1.2 s after arriving, for the pano and its two nearest links, so walking on finds them ready. Off with ⚙ hide rider.
- [x] **In looks:** the backend lays the patch over the photo before making a look or a tour stop (`LooksService.without_rider`), so new looks have no rider.
- [x] Measured on demo stops 2, 5 and 9: 100%, 100% and 96% of the rider's area from neighbours (stop 9, the route's end, has one neighbour; 4% inpainted). Checked in headless Chrome at stop 2 looking down both ways (rider gone after ~2 s on a first visit, at once on a reload); walking held 60 fps (median 16.7 ms; one 166 ms frame on the first walk while patches were being made, 33 ms at worst on repeats).
- Tried and dropped: requiring the neighbours' depth to agree with the assumed ground (only 29% filled: the true ground is 1.9–2.1 m down, not 2.2); a Poisson blend for the colour step (the step was a bug: the colour match was measured inside the rider, where the neighbours had been masked).

**Open:** owner's look (HANDOFF steps 27–30). Lines can be a few cm off where parts meet (crossing stripes at stop 5); the patch is softer than the photo; looks made before a pano's patch still show the rider (remake, or lay the patch over them too).

### Stage 7: Change highlighting

Outline what changed between two years at one spot: Mask2Former (Mapillary Vistas) on perspective views merged to the equirect; align years with Compare's depth re-projection; per-class XOR, morphology and an area filter, ignoring cars, people and sky; optional SAM 2 outlines; a "Show changes" toggle with labels; cached per pair. **Done when** a real change is outlined and labelled at a multi-year spot and parked cars and people are not flagged.

### Stage 8: Evaluation and user study

`backend/eval/run_eval.py` regenerates the report tables: walking doubling (`walk_consistency`), tour warp error per consistency mode with the photo floor, CLIP prompt adherence, timings. A static study page (randomised before/after and A/B pairs, 1–5 ratings) whose answers aggregate to CSV. **Done when** one command regenerates the tables and a teammate finishes the study in under 5 minutes.

### Stage 9: Extras (priority order)

1. Fly-through video: a route rendered offline with depth warp + FILM interpolation → MP4.
2. Ambient audio: CC0 loops by weather and time of day.
3. Narrated tour: Ollama notes per stop, labelled AI-generated.
4. Free walking: WASD along the street, rendering from the nearest 2–3 panos.
5. Time-of-day slider: move the sun and grade the scene from dawn to night (idea from the `test` branch).

## 6. Risks and open questions

| Risk | Mitigation |
|---|---|
| Sparse multi-year coverage | City chosen by measurement |
| No Mapillary reconstruction somewhere | Depth falls back to the 2.2 m ground scale |
| Free look quota (≈ 85 looks/day, ~115 Neurons a look; refused calls cost nothing) | Cache everything; precompute the demo over several days; one call per tour stop; redo Snow finishes from saved model pictures (`refinish_snow`). On 12-01 the old account refused calls all day after the UTC reset, and a new Cloudflare key was added |
| Hosted API changes or disappears | Stored looks keep working; local SD loop and Colab as fallbacks |
| MPS gaps | `PYTORCH_ENABLE_MPS_FALLBACK=1`, CPU fallback |
| CC-BY-SA share-alike | Attribution on screen, in `meta.json` and in every look |

**Open:** the demo/report deadline (how far down Stage 9 we go); the tour stop cap (10 vs 25, set by the quota); whether free-text prompts come back.
