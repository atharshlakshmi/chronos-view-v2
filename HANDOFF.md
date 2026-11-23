# HANDOFF: current status

Living document. Update it at the end of every stage (see the ritual in [CLAUDE.md](CLAUDE.md)).

## Current state

- **Stage:** Stage 4 (backend, depth, depth-warp walking) complete, **waiting for approval** (then tag `stage-4`). Stages 0–2 are approved and tagged. Stage 3 comes next.
- **Last updated:** 2026-11-22
- **What exists:**
  - `frontend/`: the working Stage 1 app. Its main parts:
    - **Map:** MapLibre with the OpenFreeMap dark style, the Mapillary 360° coverage layer, a marker and a heading cone.
    - **Viewer:** three.js 360° viewer (drag, scroll and keyboard), with panos levelled by their Mapillary SfM rotation.
    - **Navigation:** nav arrows built from sequence prev/next plus the best pano per 45° sector.
    - **Walking transitions:** the camera moves the real SfM distance between panos, which are re-projected onto a proxy scene (ground plane + facade cylinder) and crossfaded, so the ground streams past with parallax. Holding ↑ walks continuously. Map jumps use a short crossfade. The map marker glides along.
    - **Sources:** `MapillaryPanoSource` and `LocalPanoSource` (via a Vite dev plugin), with a source switcher.
    - **Export:** writes to `data/panos/<id>/`.
    - **UI:** info panel, attribution, toasts, setup banner, backend badge, and a URL hash that restores the pano and view on reload.
    - **Time travel (Stage 2):**
      - A timeline of capture years at the current spot (closest pano per year within 15 m, from other sequences).
      - Year switching that glides to that year's capture point and keeps your view direction.
      - **Compare** mode: blend slider or draggable wipe split, with automatic yaw alignment beyond SfM and a manual nudge.
      - The map colours spots by number of capture years and labels this spot's capture points by year.
      - The footer credits both creators while comparing.
    - **Depth (Stage 4):**
      - `DepthProvider` gets each pano's depth from disk (dev plugin) → backend cache → a backend job, for the current pano and the ones ahead/behind.
      - **Depth-warped walking:** both panos become depth-displaced meshes at their SfM positions; the camera moves between them with real parallax. Steps fall back to the proxy warp when either pano lacks depth.
      - **Walk** dropdown (Depth warp / Proxy warp / Crossfade, remembered), **Depth view** toggle (`V`), and a depth status line in the info panel.
    - **Tests:** 79 Vitest tests.
  - `backend/`: FastAPI with a single-worker job queue, `/depth` (Depth Anything V2 Metric-Outdoor on 10 views + SegFormer sky mask + ground calibration → `data/panos/<id>/depth.png`), `/jobs`, timings to `data/eval/timings.jsonl`, and `scripts/precompute_depth.py`. 22 pytest tests (fake models).
  - `data/panos/`: depth for all 20 demo-route stops (plus the start pano) is already computed on the owner's Mac (gitignored; rerun the precompute script elsewhere).
  - `scripts/`, `SPIKE_RESULTS.md`, `README.md`: as in Stage 0.
- **City:** Helsinki, Market Square. The start location is in `.env.example` (and the owner's `.env`).

## Stage status

| Stage | Status | Tag |
|---|---|---|
| 0 Scaffold + coverage spike | approved | `stage-0` |
| 1 Foundation | approved | `stage-1` |
| 2 Time travel | approved | `stage-2` |
| 4 Backend + depth + walking | in progress (done before 3) | – |
| 3 Weather + sun | not started (after 4) | – |
| 5 Relight + stylize | not started | – |
| 6 Consistency + precompute | not started | – |
| 7 Change highlighting | not started | – |
| 8 Evaluation + study | not started | – |
| 9 Extras | not started | – |

## How to test what exists (Stage 4)

Setup (two terminals):
- Backend: `source .venv/bin/activate && pip install -r backend/requirements.txt && uvicorn backend.api.main:app --port 8000`
- Frontend: `cd frontend && npm install && npm run dev`, then open http://localhost:5173 (the start is on the demo route).
- Optional, for an instant demo: `python -m backend.scripts.precompute_depth --demo-route` (first run downloads ~500 MB of models; then ~3–4 s per pano).

1. **Badge and depth status:**
   - The toolbar badge says "Backend: online (mps)".
   - The info panel shows "Depth: ready (stored)" (or "computing NN%", then "ready", for a new pano).
2. **Depth view:** press `V` (or click **Depth view**).
   - The pano is coloured by distance: red near, through green and blue, dark purple sky. Poles and signs stand out from the facades behind them.
   - Turn right round (the image's left/right edges meet behind the capture direction): no seam. Press `V` again to leave.
3. **Depth-warped walk:** with **Walk: Depth warp**, look down the bike lane and tap ↑.
   - The near poles and signs slide past faster than the buildings (real parallax), and the crossing stripes stay straight.
   - The browser console shows `[walk] depth 3.1 m` (DevTools, verbose level).
   - Hold ↑ along the demo route: every step should be `depth` if you ran the precompute; otherwise `proxy` until depth for the next pano arrives (about 3–4 s per pano).
4. **Compare transitions:** switch **Walk** to **Proxy warp** and step: near objects visibly stretch and swell mid-step. **Crossfade** dissolves without moving. The choice survives a reload.
5. **Fresh pano:** click a street off the route.
   - The status goes "queued on backend", then "computing NN%", then "ready".
   - `curl localhost:8000/jobs` lists the job.
   - The next step from there depth-warps once its neighbour is done.
6. **Fallback:** stop the backend (Ctrl-C).
   - Within about 15 s the badge says "Backend: offline".
   - Panos whose depth is on disk still depth-warp (the dev server serves `depth.png`).
   - New panos say "Depth: none (backend offline); walking uses the proxy warp".
   - No errors in the console. Restart the backend: depth for the current pano resumes on its own.
7. **Smoothness:** walking holds 60 fps. Measured in Chrome: worst frame 16.8 ms on depth steps, including the first one.
8. **Stages 1–2 still work:** years, compare/wipe, export, Local source, no-token banner.
9. **Checks:** `npm test` (79), `npm run lint`, `npm run build`; backend `pytest` (22).

## Known issues

- **Mapillary `captured_at` is often local time labelled as UTC** (per creator/camera). In the US this lands at night for 30–50% of spot panos; in Helsinki it causes +1–3 h shifts. The info panel shows the raw value as UTC. Stage 3 needs a per-pano correction (stored time vs. stored time minus the local UTC offset, picked by sun/shadow direction), saved in `meta.json`. Details are in SPIKE_RESULTS.md.
- **Vector-tile image IDs above 2^53 are corrupted** when decoded. The app only *draws* tiles; every fetched ID comes from the Graph API as a string.
- **"Nearby" arrows can cross into another capture year** (the link builder prefers the closest-in-time capture per direction, but uses another era if that's all there is). Stage 2 adds explicit year control.
- **Years captured far apart can't fully align.** A capture 8–12 m away sees the scene from another viewpoint; a yaw correction lines up one direction (usually the main facade), but near objects and other directions ghost. Use Wipe, or wait for Stage 4's depth reprojection. The chip tooltip and compare note show the distance.
- Yaw corrections live only for the session (per sequence) and aren't saved to `meta.json` yet.
- The timeline sits over the bottom of the viewer and can cover a nav arrow when looking down; arrows also work with ↑/↓.
- Year-count map dots come from Mapillary tiles loaded for the current view (zoom ≥ 15), so they can appear a moment after panning.
- **Depth scale is calibrated, not measured:** each depth map is rescaled so the ground 20–50° below the horizon is 2.2 m down (the model's own metric scale came out ~3.5× too far). Panos taken from a car roof or a person's head height will be a little off. `depth.json` records the scale (`stats.scale`).
- **Sky edges are blocky** in the depth view: the SegFormer mask is coarse at roof lines. In a walk, depth-edge weighting hides this.
- **Depth lags a brisk walk.** The backend computes one pano at a time (~3.6 s each, including upload and polling). Steps without depth use the proxy warp. Run `precompute_depth` for routes you'll demo.
- **Depth-edge fill:** where both panos see an occluded region badly (e.g. behind a pole close to both), it can still smear slightly mid-step. Both ends of a step are exact.
- **Compare mode doesn't use depth yet:** years 8–12 m apart still ghost when blended. Depth reprojection of the compare year is Stage 7's "year alignment" task.
- The proxy walk is still the fallback (flat ground 2.2 m below, facades 12 m away, open sky).
- Arrows are hidden when their ground point is off screen (e.g. zoomed in or looking up). Look down or zoom out to see them; ↑/↓ still walk.
- The demo route's 2026 sequence is bike-mounted, so the cyclist's back is in the nadir. Stage 6 can swap in another year's sequence.
- Graph API latency grows with result count (about 1 s for a 17 m box, 7 s for 120 m in Market Square), so searches stay small (see decisions).
- The dev plugin (`/__chronos/panos`) can write to `data/panos/`. Vite binds to localhost only; don't run `npm run dev -- --host` on an untrusted network.
- `npm run build` warns about the 500 kB chunk size (three.js + MapLibre). Code-split later if needed.
- The backend's `data/` writes are not locked across processes: don't run `precompute_depth` for the same pano while the server is computing it (the worst case is redundant work; files are written atomically).

## Decisions log

| Date | Decision | Why |
|---|---|---|
| 2026-11-20 | Free services only; no services that need a card | No budget |
| 2026-11-20 | Mapillary for imagery, MapLibre + OpenFreeMap for the map; Google dropped | Free, no card; Mapillary has exact timestamps and SfM poses; CC-BY-SA allows ML derivatives |
| 2026-11-20 | Team's previously downloaded panoramas not used | Owner's choice |
| 2026-11-20 | Compute on Apple Silicon via MPS (M3 Pro 36 GB; teammate has M5); Colab optional | Free, enough memory for SD1.5 / ControlNet / IC-Light |
| 2026-11-20 | Test city chosen by measured multi-year Mapillary 360° coverage (Berkeley not required) | Making the idea work and look good matters more than location |
| 2026-11-20 | No ethics approval needed for the user study | Owner confirmed |
| 2026-11-20 | Single work track; staged hand-offs via CLAUDE.md + HANDOFF.md | Any teammate can pick up a stage |
| 2026-11-20 | Python 3.12 venv at repo root `.venv`; Node 22 | Available on the dev machine |
| 2026-11-20 | Repo renamed to `chronos-view-v2` (folder + future GitHub repo) | Owner already has a repo called `Chronos-View` |
| 2026-11-20 | **City: Helsinki Market Square**; backup Berlin | 8 capture years at multiple spots and 7.7 years per route stop; timestamps far more reliable than SF/Seattle; iconic, sunny scenes. Berkeley has 0 multi-year spots |
| 2026-11-20 | **Demo route:** sequence `nwixHmVg87G1YMDtRul9QI`, 20 stops, about 101 m (IDs in SPIKE_RESULTS.md) | Best mix of year depth and scene quality |
| 2026-11-20 | Heading convention `yaw = computed_compass_angle + (u − 0.5)·360°` **verified** visually across 4 cities | Rows with headings up to 230° apart line up after rotation |
| 2026-11-20 | Single `.env` at the repo root, read by both Vite (`envDir: '..'`) and the backend | One place for config |
| 2026-11-20 | `scripts/` has its own `package.json` (tsx, vector-tile, pbf); the spike imports `frontend/src/core/geo.ts` | Keeps spike-only deps out of the app; one copy of the geo maths |
| 2026-11-20 | **Panos are oriented by Mapillary `computed_rotation`** (OpenSfM: world→camera axis-angle; camera x right, y down, z forward), with a level-camera-at-`heading` fallback | Verified: the camera forward axis reproduces `computed_compass_angle` to 0.1° on 8 panos; demo-route bike captures are tilted 22°, others 1–5° |
| 2026-11-20 | The shader samples by **world direction** through a per-pano `mat3` (`uRotA/uRotB`) | Two panos (Stage 2 years) blend aligned without moving the camera |
| 2026-11-20 | `PanoSource.getLinks()` is split from `getMetadata()` | Links need a neighbourhood query; the image no longer waits for it (first image 5.3 s → 1.2 s) |
| 2026-11-20 | `findNearest` searches 12 m first, then widens; links come from cached 60 m area queries reused while walking | Graph API latency scales with result count; walking steps reach full resolution in about 0.4 s |
| 2026-11-20 | Links: sequence prev/next plus the best pano per 45° sector (closest in time among near-equals), ≥ 30° apart | Arrows along the street and at junctions, staying in the same era when possible |
| 2026-11-20 | `LocalPanoSource` + Export use a Vite dev-server plugin (`frontend/vite-plugins/panoStore.ts`); without it, Export downloads the files instead | Frontend-only, no backend dependency; ID whitelist; atomic writes; meta must carry attribution |
| 2026-11-20 | MapLibre worker set explicitly via `setWorkerUrl(…?url)` | MapLibre 6 resolves its worker from `import.meta.url`, which Vite pre-bundling breaks |
| 2026-11-20 | Basemap: OpenFreeMap `dark` style; its credits come from the tile TileJSON | Matches the dark UI; no duplicate credit |
| 2026-11-20 | **`Transition` interface plus `walk` and `crossfade` pulled forward from Stage 4** (owner asked for natural walking). `walk` = proxy-scene re-projection while the camera moves the SfM offset; depth-warp stays in Stage 4 | Walking felt choppy; the proxy gives real ground parallax with no backend |
| 2026-11-20 | Transitions are pure `frame(t)` functions (mix, travel, warp); the viewer animates them | Unit-testable; Stage 4's depth-warp plugs in without viewer special cases |
| 2026-11-20 | Steps animate with the 2K preview; full resolution loads after a 250 ms pause and is uploaded in ~4 MB strips per frame (`copyTextureToTexture`), then swapped in | A single 8K upload blocked ~230 ms; now max frame 16.8 ms while walking and no stall on sharpening |
| 2026-11-20 | Step keys pressed mid-step are queued (auto-repeat steps are dropped on key release) | Holding ↑ walks continuously; a tap still counts |
| 2026-11-21 | Stage 1 approved implicitly (owner moved on to Stage 2); tagged `stage-1` locally, not pushed | |
| 2026-11-21 | **Year alignment:** 2D blurred gradient-magnitude features over the 0–35° elevation band (0.5° bins), NCC over ±10° yaw, applied only if it beats SfM-at-zero by ≥ 0.01 and isn't at the search edge (`core/align.ts`) | Prototype on the 8-year spot: 2D features cut transitivity error to median 0.4–0.9° (1D profiles: 3.4°, p90 22°); proxy re-projection made it worse; SfM is usually within ~1°. Live: 5 of 6 years left alone, 2021 (8 m away) corrected −6.9° and visibly better |
| 2026-11-21 | Corrections stored per **sequence**, relative to the spot's anchor pano | SfM heading error is shared within a reconstruction, so a corrected year stays aligned while walking in it |
| 2026-11-21 | Compare blends by plain world direction (no proxy warp); year switches use a slower proxy glide (`yearSwitchTransition`) | The proxy hurt static alignment, but a glide hides the position jump between years |
| 2026-11-21 | History = closest pano per year within 15 m from other sequences (`sources/history.ts`), computed from the cached link area (no extra Graph API call) | PLAN Stage 2; cheap |
| 2026-11-21 | Multi-year map highlight computed in the browser from loaded vector tiles (positions + `captured_at` only) | No extra requests; unsafe tile IDs never used |
| 2026-11-21 | While comparing, the footer credits both creators | CC-BY-SA attribution for every image on screen |
| 2026-11-22 | Stage 2 approved; tagged `stage-2` locally | Owner approved |
| 2026-11-22 | **Stage 4 before Stage 3.** Depth-based fog moves to Stage 3 | Nothing in 4 needs 3; depth fixes Stage 2 ghosting and the proxy-walk smear, and front-loads the MPS/ML risk. Stage 5 needs both, so the swap costs nothing |
| 2026-11-22 | Depth = Depth Anything V2 **Metric-Outdoor Base** on 10 views (8 × 100° around the horizon, 2 × 110° up/down, 518 px), radial distance, per-view log-scale aligned by least squares on overlaps, log-space blend to 1024×512 | 1.8–3 s per pano on MPS; tests show seam-free output and recovery of ±25% per-view scale errors |
| 2026-11-22 | **SegFormer-B2 (ADE20K) sky mask** → sky = 650 m | The depth model gives sky 30–70 m, so a depth threshold flagged only ~6% as sky; the mask gets ~43% (about the upper hemisphere) |
| 2026-11-22 | **Ground calibration to 2.2 m camera height** | Raw model put the camera 5–8 m up (scale ~0.28 on every demo stop); after calibration a corner building is ~15 m and the crossing sign ~8.6 m, which is plausible. SfM step lengths are metric, so depth must be too |
| 2026-11-22 | `depth.png` = 16-bit cm (65000 = sky) next to the pano; frontend decodes with `fast-png` | One format for backend, dev plugin and browser; browsers decode PNGs to 8 bits |
| 2026-11-22 | Depth warp = displaced sphere meshes (512×256) rendered into two half-float targets and blended by weight; edge weight from the log-depth jump over 1.5 texels | Exact at both ends, real parallax in between, ~0 cost per pixel (vs per-pixel ray marching); meshes need `frustumCulled = false` because displacement happens in the shader |
| 2026-11-22 | Depth source order: dev-plugin file → backend `/panos/{id}/depth.png` → backend job (upload the 2K preview; Local panos let the backend use its stored copy first) | Depth computed once also works with the backend offline; uploads avoid backend access to Mapillary and work through a Colab tunnel |
| 2026-11-22 | Warp mode chosen once per step; known depth passed into `transitionTo` | Depth attached after the call was too late (bug found in browser testing) |
| 2026-11-22 | Depth shaders compiled with `compileAsync` when the first depth map arrives | The first depth step stalled 367 ms; now 16.8 ms worst frame |
| 2026-11-22 | Missing-file probes return 204 (`?optional`) on the dev plugin and backend | Browsers log every 404 as a console error |
| 2026-11-22 | `/looks` deferred to Stage 5; browser depth (transformers.js) and the Colab notebook skipped for now | Not needed yet; depth on disk already covers the offline demo |

## Next steps

1. Owner runs the manual test above and approves Stage 4, then tag `stage-4` (tags `stage-1`, `stage-2` are also local only; push when wanted).
2. Stage 3: Open-Meteo archive client, suncalc sun position in the pano's frame (use `viewMath`; note the timestamp issue in SPIKE_RESULTS.md), Historical vs Creative tabs, cheap effects (fog, which can now be depth-based where `depth.png` exists; rain/snow; grading; sun marker).
