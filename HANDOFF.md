# HANDOFF: current status

Living document, updated at the end of every stage (ritual in [CLAUDE.md](CLAUDE.md)). Last updated 2026-12-01 (Snow on the actual photo; Stage 5c built).

## Status

| Stage | Status |
|---|---|
| 0–4, 5, 6, 6b | approved (local tags `stage-0` … `stage-6b`, not pushed) |
| **5b** Hosted looks, three presets | built; **Snow is put on the actual photo** (12-01): buildings stay the photo, the model gives the snow and sky; **owner review pending** |
| **5c** Viewer effects (`test` branch ideas) | built 12-01: instant grade, fog without depth, rain ≥ 1.5 px, dynamic resolution, `?debug` overlay, headless checks; **owner review pending** |
| **6c** One shared street | built; walking accepted by the owner ("good for now"); shared Snow tours judged again after the Snow fix |
| 7–9 | not started |

City: **Helsinki Market Square**; demo route `data/routes/demo.json` (20 stops). **Cached data was cleared on 11-30**; demo depth was rebuilt on 12-01 (`precompute_depth --demo-route`), but looks still have to be remade as tours. The numbers in these docs were measured before the clear. 5b and 6c were built by two Claude sessions working on `main` in the same folder (see CLAUDE.md hard rules).

## What exists

- **Map and viewer:** MapLibre (OpenFreeMap) with Mapillary coverage, multi-year dots, route line and place search; our three.js viewer levelled by SfM rotation; nav arrows; URL keeps pano and view.
- **Walking:** depth warp (proxy and crossfade as options) at a walking pace along smooth curves, through panos while ↑ is held; turn with the street, motion blur, rider mask, smooth light between captures. Depth is **fitted to Mapillary's 3D reconstruction** (6c), which cut mid-step doubling by ~80%.
- **Time travel:** year chips in the capture card, Compare (blend/wipe) aligned by gradient matching and depth re-projection.
- **Weather and sun:** Open-Meteo at the capture hour, local time, sun marker, per-sequence capture-time check.
- **Looks:** Snow, Rainy night, Cyberpunk night in ~10 s from FLUX.2 [klein] on Cloudflare Workers AI (free quota ledger); shown as finished pictures (Snow is put on the actual photo at full resolution by the backend, 12-01) with depth weather effects (glow on bright lights, gusting snow, fainter rain, fog capped at 120 m; no viewer wet ground on hosted looks). The old local SD looks stay on disk, unused.
- **Tours:** search, Follow street / Record my walk, one job per route; **Shared street** (default) gives the route one look, Independent makes each stop separately; Prev/Play/Next. Snow on the demo route measured 5.17 shared vs 12.79 independent (plain photos 9.6); those looks were cleared and are remade after the Snow fix.
- **Backend:** FastAPI, single-worker job queue: `/depth`, `/looks`, `/routes`, `/tours`, `/jobs`, `/health` (with quota). Logs in `data/eval/` (timings, tours, consistency, quota).
- **Tests:** 142 Vitest, 69 pytest (fake models and editor, no network).

## How to test

Start the backend and the frontend ([README.md](README.md)), open http://localhost:5173.

**6c: walking**
1. Hold ↑ from demo stop 1 for ~10 s. Facades, the far square and road markings stay single mid-step instead of sliding apart into two copies; a lamp post right beside the path may still double a little.
2. After `precompute_depth --demo-route`, `python -m backend.eval.walk_consistency` prints doubling ≈ 0.75° and pop area ≈ 29% (`--depth-file depth_raw.png` shows the old 3.9° / 86%).
3. A new street off the route: its depth job ends with "fitting depth to Mapillary's reconstruction", and **Details → Photo** says depth is ready.

**6c: shared street tours**
4. (After the Snow fix, once the demo Snow tours are remade, shared street and independent.) Tour (`T`) → Route → **Helsinki Market Square (demo)** → Look: **Snow · shared street**. Prev/Next through stops 1–6: the same buildings, trees, cars and sky keep the same snow from stop to stop; only the ground right under the camera differs a little.
5. Compare with **Snow · independent**: the market side, trees and sky change from stop to stop. The look list shows each one's warp error (lower is steadier).
6. A new route (**Follow street**, 6–8 stops): pick Look **Snow** and Consistency **Shared street**; the card says it isn't made yet → **Make Snow for all stops**: keyframes first, then every stop; finished stops turn amber, and the card then says "20/20 stops" (or N/N) with the warp error. Switching Consistency or Look shows that combination at once if it exists, else offers to make it.

**5b: looks**
7. **Snow on the photo (12-01):** demo stop 8, `L` → **Snow** (already made, no quota). Every building, window, awning, sign and car is the original photo, as sharp as with the look off. The street and pavements carry the model's snow with tyre tracks and line up with the real kerbs and crossings (no doubled stripes). The sky is a smooth grey with nothing floating above the roofs. Posts and bollards are intact. `B` switches to the original and the city is the same. Known weak spot: a car right beside the camera can get a smeared snow patch.
8. `L` → **Snow**, **Rainy night**, **Cyberpunk night** on demo stops 3, 8 and 14: each in ~10–20 s, no seam behind you, buildings and signs kept; Cyberpunk shows neon signs (not a tint) and starts at Photo detail 0%.
9. Without the Cloudflare keys the card explains that new looks need them; with the quota used up it says so (and when it resets); otherwise it shows how many looks are left today. Stored looks still show.
10. Start a tour (or depth for a new spot), then pick a look: the look still arrives in ~10 s.

**5c: instant grade and viewer effects**
11. Stop the backend, open demo stop 3, `L` → **Rainy night**: within a second the street turns to dusk-dark with a night sky, rain and fog, and the card says "showing a light version". `B` shows the original with no grade. Weather effects off removes it.
12. Backend on, a stop with no look yet, pick **Snow** (one look, ~115 Neurons): the grey grade shows at once, then the finished look fades in over it with no jump in brightness.
13. A pano with no depth yet (a new street, at once): Snow or Rainy night shows haze thickening towards the horizon instead of no fog.
14. Rainy night at 1440×860: far rain streaks fade out rather than flicker.
15. Open `http://localhost:5173/?debug`: a small overlay shows the frame time and pixel ratio. Hold ↑ to walk with Rainy night: about 16.7 ms. With DevTools → Performance → CPU 4× slowdown the ratio drops in 0.25 steps (floor 0.75) and recovers afterwards.
16. `.venv/bin/python scripts/visual_check.py 1657815338866363 --preset snow --views 0:-10:90 --out /tmp/check` saves screenshots (stop the backend first so a missing look is not made).

**Checks:** `pytest`; `cd frontend && npm test && npm run lint && npm run typecheck && npm run build`.

### Regression checklist (whole app)

- **Layout:** panorama fills the window; mini-map top right (`M`); one card at a time in the left column; ⚙ shows Imagery, Walking, Speed, Depth view, backend status, and the Walking options / Keyboard shortcuts folds; nothing at the bottom except credits until Compare; at 390 × 800 with Compare and Looks → Options open, nothing overlaps; the spinner lists tasks and Cancel works.
- **Map and viewer:** a click on coverage loads the nearest pano; drag, zoom and keys work; horizon level, north correct; reload reopens the same spot; credits visible.
- **Walking:** one step per arrow click; held ↑ walks without stopping and brakes on release; Shift + ↑ glides; ⚙ → Speed survives a reload; no bob; turns with the street; motion blur only while moving; the next pano's rider never shows on the street ahead; stays in one capture year; crossing to another capture eases its colours; Depth/Proxy/Crossfade selectable.
- **Depth:** `V` shows depth with no seam; with the backend stopped the menu says offline and walking still works.
- **Time travel:** several years at Market Square; switching keeps the view; Compare blends and wipes, `,` `.` nudge; both photographers credited.
- **Weather and sun:** weather, local time and sun ring on the visible sun (2019, 2024, 2025); the time check corrects 2019 and 2023 by −3 h; manual choice remembered.
- **Looks:** grow in from the ground; Weather effects work; no Strength or Photo detail sliders; `B` fades; a styled spot shows its look on return, offline too.
- **Tours:** search flies there; routes draw with amber finished stops; Prev/Play/Next walk them; Follow street and Record my walk build routes; Cancel stops a tour job.
- **Export:** saves the pano; ⚙ → Imagery → Local opens it.

## Known issues

**Data and depth**
- `captured_at` is often local time labelled UTC; the capture-time check fixes it per sequence only when the sun is visible.
- Vector-tile IDs above 2^53 are corrupted, so only Graph API IDs are fetched; Graph latency grows with the bbox (1–7 s), so queries stay small and areas are prefetched.
- Where Mapillary has no reconstruction, depth keeps the 2.2 m ground scale (≈ 1.5× too short for facades). Objects right next to the camera can still double mid-step (remaining walking doubling ≈ 0.75°).
- Depth isn't computed while walking (jobs wait for 1.2 s standing still), so a first walk off the precomputed route can use the proxy warp.
- Rider mask: AI-made, can miss a bag or an arm; a little rider can show just under the path.

**Weather**
- ERA5 weather (~25 km, hourly) can disagree with the photo; without Open-Meteo the time zone is a longitude guess. `suncalc` pinned to 1.9.0.

**Time travel**
- Objects present in only one year ghost in Compare; yaw nudges last only for the session.

**Looks and tours**
- **Cloudflare's daily allocation does not reliably reset at 00:00 UTC:** on 12-01 at 04:00 UTC, with nothing spent that day, it answered "you have used up your daily free allocation of 10,000 neurons" (a later reset, or another user on the account). The ledger then records the day as used up.
- Free quota ≈ 85 looks a day (≈ 115 Neurons each). A shared-street tour still needs one call per stop (keyframes plus each stop's own look for its near ground). Our Neuron ledger undercounts: on 11-30 Cloudflare reported its daily limit reached while the ledger showed 6,296 / 10,000, so the "looks left" count is optimistic late in the day.
- Shared street: some mid-distance things seen at a slant stretch (a red streak from a car, a teal patch on a roof), and a lamp post right beside the camera can look semi-transparent.
- Looks are low quality up close: the model sees the whole pano at 496×240 and the result is upscaled ~14× on screen. Prompts v3 ask for textured snow; more sharpness needs tiled views (PLAN 5b item 1, ~4× quota). Small things (signs, people) can change between stops; the rider is restyled too (hidden while walking).
- Shared street: the ground right under each stop is that stop's own look, so it can differ slightly between neighbours; a keyframe's errors are copied to every stop that uses it. Single looks from the Looks card are not shared.
- Tour stops not exported locally are fetched from Mapillary by the backend (token in `.env`). A tour's "sun at capture time" is the first stop's.

**UI and tooling**
- The compare bar can cover a nav arrow when looking down; year dots on the map appear at zoom ≥ 15.
- The dev plugin can write to `data/panos/`: don't run Vite with `--host` on an untrusted network. The build warns about a chunk over 500 kB.
- Saving any `.py` file restarts the `--reload` backend and kills running jobs.

## Decisions log

| Date | Decision | Why |
|---|---|---|
| 11-20 | Free services only (Mapillary, MapLibre/OpenFreeMap, Open-Meteo, Nominatim); MPS on the owner's Mac | No budget; Mapillary has exact timestamps, SfM poses and CC-BY-SA |
| 11-20 | Helsinki Market Square, demo sequence `nwixHmVg87G1YMDtRul9QI` (20 stops, ~101 m) | 8 years at several spots, reliable timestamps |
| 11-20 | Orientation from `computed_rotation`; `getLinks()` split from `getMetadata()`; links = sequence + best pano per 45° sector | Reproduces compass to 0.1°; first image 5.3 s → 1.2 s; arrows at junctions |
| 11-20 | Local source and Export through a Vite dev plugin; transitions as pure `frame(t)` functions; full resolution streamed in strips | Works without a backend; testable; no 230 ms upload stalls |
| 11-21 | Year alignment by gradient NCC per sequence; history from the cached link area | Median 0.4–0.9° error; no extra requests |
| 11-22 | Stage 4 before 3; depth = Depth Anything V2 on 10 views + SegFormer sky + 2.2 m ground scale; 16-bit cm PNG; depth warp = displaced sphere meshes | Seam-free in 2–3 s; one format everywhere |
| 11-23 | Depth jobs only after 1.2 s standing still; worker decode; link areas prefetched; Compare re-projects through depth × a searched per-pair scale | Walking stutter and pauses removed; facades line up across years |
| 11-24 | Weather via Open-Meteo with zone names for local time; capture-time check by hypothesis test on the clipped sun | Exact daylight saving; blind sun detection failed |
| 11-24 | UI redesign (full-window panorama, glass panels, one activity pill); cheap screen-space weather effects dropped | Owner's requests |
| 11-24 | Local looks: SD 1.5 + ControlNet with our own loop and wrap-around convs; relighting by a shading composite, not IC-Light; looks found by exact params | 65 s, seamless; IC-Light needs another base model |
| 11-24 | Tours: one job per route × look, stops published as they finish; warp-and-refine consistency | Warp error 18.3 → 14.3 |
| 11-28 | Walking as motion (cruise through panos, brake on release), next pano loaded mid-step; colour grading across captures; nearly opaque glass | Owner: walking not seamless, light jumps, top bar flicker |
| 11-29 | 6b: walking pace on Hermite curves, no body motion, rider mask `rig.png`, looks drawn over the photo, weather presets per region, calmer UI, years in the capture card | Owner's realism and UI requests |
| 11-29 | 5b: looks on Cloudflare Workers AI (FLUX.2 [klein] 4B), three presets, `LookParams.engine = "hosted"`, no prompt/Light/Quality; regions blend dropped for hosted looks | Local looks too slow; 8–22 s and ~115 Neurons a look; `engine` keeps old cache keys apart |
| 11-29 | Stages 5, 6, 6b approved; 6c before finishing 5b; 5b and 6c in two sessions on `main`, each committing only its own files | Owner's requests |
| 11-29 | 6c A: depth fitted to Mapillary's `sfm_cluster` points in the depth job (raw kept); walking measured by tracked corners at the step midpoint | Our poses are the reconstruction's; our depth was ~1.5× too short in its frame. Dense flow and depth gaps overstated the ground |
| 11-29 | 6c A: no fused mesh, geometry warp mode or pose refinement | Fusing halved depth disagreement but not the doubling; exact positions gave the same numbers |
| 11-30 | 6c B: shared street = keyframes (each shown the street so far) + every stop baked from them, closest keyframe per surface, own look (with the shared view as reference) where keyframes saw the surface poorly | Owner's "one appearance map" idea. Baking only from keyframes smeared the near ground and copied riders, so each stop keeps one call for what only it sees well |
| 12-01 | Snow composite v4: the model's picture registered to the photo (affine ECC), snow only on up-facing surfaces or at ground height (from depth), the sky as the look's colour only, input exactly 2:1, no footprints in the prompt; model pictures kept (`<key>.model.jpg`, `refinish_snow`) | Real looks came back squashed ~4% and shifted ~5% (doubled crossings, a ragged horizon), posts were eaten, the model's roofs floated in the sky, footprints were giant |
| 12-01 | Stage 5c built from the `test` branch: instant grade on the plain photo (fades out under the look, stays as a light version when none can be made), fog without depth, rain ≥ 1.5 px, dynamic resolution, `?debug`, `scripts/visual_check.py` | Owner asked for the new PLAN ideas; no snow cover or wet ground (rejected 12-01) |
| 12-01 | No overlay: a look is a finished picture (Strength and Photo detail removed). Snow is put on the actual photo in the backend (`pipeline/snow.py`): photo pixels toned to the look's light, the model's snow where it painted snow (mask snapped to photo edges), its sky; full-resolution upload, capped at 4096 px | Owner: an overlay makes no sense; the snow has to be on the actual photo and the city must look the same as the original |
| 12-01 | Viewer snow layer (photo facades at Photo detail 90%, settled snow from depth) tried and reverted | Owner: the viewer's snow looks bad; keep the falling snow, take the snow from the model |
| 12-01 | Hosted prompts v3: no baked falling snow, rain streaks, haze or steam; Snow asks for trampled, uneven snow with ruts, slush, footprints and banks; crisp, saturated lights at night | The viewer draws falling snow, rain, fog and glow (baked in at 496 px they smear and double up); the owner's complaint was flat white snow |
| 11-30 | Docs reorganised: PLAN summarises approved stages, HANDOFF tests only open stages plus one regression checklist, README is setup only | Owner: simpler, shorter, no repetition |
| 11-30 | 5b: hosted looks get their own job lane; viewer defaults stay in the frontend (offline); no procedural snow on top of hosted Snow; CLIP review check per preset (Snow judged on realism) | A 10 s look waited minutes behind GPU jobs; the hosted Snow already covers up-facing surfaces; Snow's complaint was realism, and "white paint" vs snow was not separable for CLIP |

## Next steps

1. **Snow review:** make one real Snow look at stop 8 (step 7) once Cloudflare accepts calls again (delete `data/eval/quota.json` if the card still says used up), then the owner reviews it. If it's still flat or soft: PLAN 5b item 1 (tiled views, ~4× quota, owner decides). If approved: remake the demo Snow tour.
2. Owner reviews Rainy night and Cyberpunk (step 7); tag `stage-5b` / `stage-6c` on approval.
3. The demo route still lists the Snow tours cleared on 11-30: the Tour card says they're made, but the stops show the photo. Remove those entries from `demo.json` (or remake the tours) before testing tours.
4. 5b open items: demo-route Rainy night and Cyberpunk in shared-street mode, one per day after 00:00 UTC (≈ 2,500 Neurons each; POST /tours with the demo route, `consistency: "shared"`); then `python -m backend.eval.looks_sheet --make` for the owner's review sheet (stops 3, 8, 14).
5. Stage 7: change highlighting (reuse Compare's depth re-projection).
6. Push `main` and the tags when wanted.
