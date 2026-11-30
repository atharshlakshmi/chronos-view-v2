# HANDOFF: current status

Living document; update at the end of every stage (ritual in [CLAUDE.md](CLAUDE.md)). Last updated 2026-11-29.

## Status

| Stage | Status | Tag |
|---|---|---|
| 0 Scaffold + coverage spike | approved | `stage-0` |
| 1 Foundation | approved | `stage-1` |
| 2 Time travel | approved | `stage-2` |
| 4 Backend + depth + walking (done before 3) | approved | `stage-4` |
| 3 Weather + sun | approved | `stage-3` |
| 5 Looks (ML relighting and styles) | approved | `stage-5` |
| 5b Hosted looks, three presets (Snow, Rainy night, Cyberpunk night) | **in progress**: hosted looks in the app (~10 s), cut to three presets; spike: go. Left: viewer fixes from 1b, tours with hosted looks, demo route looks | – |
| 6 Tours and consistency | approved | `stage-6` |
| 6b Realism pass (walking feel, weather looks, calmer UI) | approved | `stage-6b` |
| 6c One shared street (shared geometry, looks that see each other) | **in progress**: Part A done (depth fitted to Mapillary's reconstruction: mid-step doubling −81%, pop area −66%; fused geometry tried, no gain); owner's walking check, then Part B | – |
| 7–9 | not started | – |

Tags are local only (not pushed). City: **Helsinki Market Square**; start location in `.env.example`.

## What exists

- **Map:** MapLibre (OpenFreeMap dark), Mapillary 360° coverage, marker and heading cone, multi-year spot dots.
- **Viewer:** three.js 360° viewer levelled by SfM rotation; nav arrows (sequence prev/next plus the best pano per 45° sector); URL hash restores pano and view.
- **Walking:** the camera moves the real SfM offset. **⚙ → Walking** picks Depth warp (default), Proxy warp or Crossfade. Depth warp falls back to the proxy when either pano lacks depth. Holding ↑ walks at 1.6 m/s (⚙ → Speed: Walk / Brisk / Glide; Shift + ↑ glides at 6.5 m/s) through panos (no stop at each one; brakes onto a pano on release), along a smooth curve with no corner at each pano, stays in the same capture run, and prepares the next pano's image and depth mid-step. Turning with the street, motion blur and hiding the camera rig are ⚙ switches (all on); there is no body motion (removed 11-29). Mid-step, the rider under each camera (`rig.png`, a SegFormer mask made with the depth) gets almost no weight, so the other pano's street shows instead of the next pano's rider. The depth blend uses a soft depth test, angle weights and a per-step depth ratio between the two panos.
- **Sources:** Mapillary and Local (`data/panos/` via a Vite dev plugin); Export writes there.
- **Time travel (Stage 2):** year chips in the capture card (hidden when a spot has one capture), year switching that keeps the view direction, and Compare (blend or wipe) with automatic yaw alignment and a manual nudge.
- **Depth (Stage 4):** `DepthProvider` loads depth from disk → backend cache → a backend job, for the current pano and its neighbours. Also a **Depth view** toggle (`V`) and a depth status line.
- **Weather and sun (Stage 3):** the capture card (top left; **Details** for the full list) shows Open-Meteo weather and the sun at the capture hour, in local time, with a sun marker in the viewer. A per-sequence **capture-time check** compares the sun in the photo with the two readings of the timestamp; the user can override it, and Export saves it as `timeCorrection` in `meta.json`. No backend needed.
- **UI (11-24 redesign, calmer 11-29):** full-window panorama with glass overlays: top bar (Looks, Tour, Export, ⚙) + capture card (top left), expandable mini-map (top right, `M`), activity pill (bottom left) for anything loading or computing, credits (bottom right); the years are chips in the capture card, and the compare bar (bottom centre) shows only while comparing. One card at a time in the left column (the capture card steps aside while Looks, Tour or ⚙ is open); less-used settings fold away (Looks → Options; ⚙ → Walking options, Keyboard shortcuts); the column stops above the compare bar and activity pill (`ui/layout.ts`).
- **Looks (Stage 5, replaced in the app by 5b's hosted looks; the local loop remains for params without `engine`):** the Looks card (wand, `L`): 10 presets or a prompt, light (as photographed / sun at capture time / chosen sun), quality (Standard 1536×768 ~65 s, Quick 1024×512 ~26 s). SD 1.5 + ControlNet Depth on the whole equirect with wrap-around convolutions (no seam); sun relighting via a depth-normal shading map in the init image. Photo/Look toggle (`B`, fades). Since 11-29 the viewer draws the look over the photo: **Strength**, **Photo detail** (look tones × photo detail) and **Weather effects** (depth fog, wet ground with reflections, 3D snow/rain) in the Looks card; a new look grows in from the up-facing surfaces. Weather presets (Snow, Rainy night, Autumn) are made with `scope: "regions"` (per-pixel strength from depth: up-facing and sky strong, facades light) plus ControlNet Canny. Looks are cached in `data/panos/<id>/looks/` and found again by their params, also offline and while walking.
- **Tours (Stage 6):** the Tour card (route icon, `T`): Nominatim place search; routes by **Follow street** or **Record my walk** (≤ 25 stops, saved in `data/routes/`); **Make … for all stops** runs one backend job in walking order (stops usable as they finish; amber on the map); consistency by warp-and-refine (previous stop's look warped through depth + SfM poses, refined by differential img2img) with optional LAB colour lock; Prev/Play/Next. The demo route (`data/routes/demo.json`) has Snow (smooth, 1536×768) precomputed for all 20 stops (mean warp error 12.3), plus Quick test looks for the first 6 stops in all three layers. Walking the route with looks holds 60 fps (one 33 ms frame over 4 steps).
- **Backend:** FastAPI with a single-worker job queue: `/depth`, `/looks`, `/routes`, `/tours`, `/jobs`; timings in `data/eval/timings.jsonl`, tour warp errors in `data/eval/tours.jsonl`; `scripts/precompute_depth.py` and `scripts/precompute_route.py`. Depth for all 20 demo stops and the demo looks are on the owner's Mac (gitignored; `demo.json` is tracked).
- **Hosted looks (Stage 5b, 11-29):** the Looks card has three presets (Snow, Rainy night, Cyberpunk night), each made in ~10 s by FLUX.2 [klein] on Cloudflare Workers AI (`pipeline/hosted.py`: seam pass, daily Neuron ledger, 503 without keys, 429 when the quota is used). `LookParams.engine = "hosted"` keeps these apart from the old local looks, which stay on disk but no longer show. No prompt box, Light or Quality. Each preset starts at its own Photo detail (Cyberpunk 0). `scripts/spike_hosted_looks.py` makes side-by-side sheets.
- **Tests:** 142 Vitest, 65 pytest (fake models; hosted looks with a mock HTTP transport and a fake editor).

## How to test (Stage 6b: realism pass)

Setup as below (backend + frontend). The first weather look downloads ControlNet Canny (~0.7 GB) once.

**Walking**
1. **Pace:** at Market Square on the demo street (stop 1, face west), hold ↑ for ~10 s: a walking pace (~1.6 m/s, about 3 s per pano), no stop at any pano, no sharp turn where the street bends; release and it slows onto a pano. A single tap moves one pano in about 3–4 s.
2. **Glide:** Shift + ↑ glides at the old speed; **⚙ → Speed → Glide** makes it the default; the choice survives a reload.
3. **Steady camera:** no bob or sway while walking; round a bend the view turns with the street, and **⚙ → Turn with the street** off stops that.
4. **Motion blur:** the screen edges blur a little while moving and are sharp at rest; **⚙ → Motion blur** off removes it.
5. **Camera rig:** look straight down: the cyclist is blurred away. Hold ↑ on the demo street looking ahead and a little down (pitch about −30°): the next pano's rider (hood, helmet, handlebars) no longer appears on the street ahead mid-step. **⚙ → Hide camera rig** off brings it back.
6. **Smoothness:** walking holds 60 fps (DevTools performance, or `__chronos.viewer` in the console).

**Calmer UI**
7. **One card at a time:** open Looks, Tour or ⚙: the capture card steps aside; close it and the card comes back.
8. **Folds:** ⚙ shows Imagery, Walking, Speed, Depth view and the backend line; **Walking options** and **Keyboard shortcuts** unfold. Looks shows presets, the prompt and a status line; **Options** holds light, strength, photo detail, effects and quality. Tour with no route shows only search, Route, Record and Follow.
9. **Years in the card:** at Market Square the capture card shows the year chips (current one amber) and **Compare**; the bottom of the screen is empty. **Compare** brings up the bottom bar (slider, Blend/Wipe, ×; the compared year is violet in the card); × or Esc hides it again. A spot with one capture shows no year row.
10. **No overlap:** at 390 × 800 (DevTools device mode), turn Compare on and open Looks → Options: the column stops above the compare bar and scrolls.

**Weather looks**
11. **Weather version:** Looks → **Snow** at a spot with no look: when done, the same buildings, windows and signs, with snow on the ground and roofs; it grows in from the ground over ~2 s.
12. **Older looks:** on demo stop 1 the stored (older) Snow shows, and the card says it's an older version with **Make the weather version**.
13. **Sliders** (Looks → Options): **Strength** 0% → photo, 100% → look; **Photo detail** 0% → the look exactly as made (an older look shows a different town there), 55% → the real street.
14. **Effects:** snow falls in front of the buildings, drifts as you look round and walk, and disappears behind them; far buildings fade into fog. **Rainy night**: rain streaks and wet ground reflecting the street. Unticking **Weather effects** removes them and keeps the look.
15. **Photo / Look** (`B`) fades between the two.
16. **Tours:** a new **Make Snow for all stops** uses the weather version and still says *smooth* consistency; the demo route's stored Snow still plays.
17. **Checks:** `npm test`, `npm run lint`, `npm run typecheck`, `npm run build`, `pytest`.

## How to test (Stages 5 and 6)

Setup: `uvicorn backend.api.main:app --port 8000` (the first look downloads ~2.6 GB of weights once) and `cd frontend && npm run dev`, then open http://localhost:5173.

**Stage 5: looks**
1. **Make a look:** wand (or `L`) → **Snow**. The activity pill shows "Styling: Snow · step N/15 · ~N s"; after about a minute the panorama turns snowy with the same buildings. Keep dragging meanwhile: the view stays smooth.
2. **No seam:** turn all the way round; there is no line behind you.
3. **Before/after:** **Photo / Look** or `B` flips between them.
4. **Quick:** Quality → Quick, pick **Watercolour**: done in about 30 s.
5. **Sun:** Light → **Choose the sun**, Sunlight preset, direction 90° then 270°: opposite facades are lit, and the lit side matches where the sun ring would be. **Sun at capture time** uses the weather card's sun.
6. **Prompt:** type "a street on Mars" + Enter.
7. **Cache:** walk away and back, or reload: the look appears at once without a new job.
8. **Offline:** stop the backend: stored looks still show; for a spot without one the card says to start the backend.

**Stage 6: tours**
9. **Demo route:** route icon (or `T`) → Route → **Helsinki Market Square (demo)**. It goes to stop 1 and draws the route (amber = has a look). Look → **Snow · smooth**. **Next**, **Prev** and **Play** walk it, each stop snowy. Works with the backend stopped.
10. **Search:** type "Senate Square, Helsinki" + Enter, click the result: the map expands and flies there, and a panorama nearby loads.
11. **Build a route:** face along a street, **Follow street**: a route of up to 12 stops appears on the map. Or **Record my walk**, walk a few steps, **Stop recording**.
12. **Generate:** pick a look in the Looks card (e.g. Autumn, Quick), then **Make Autumn for all stops** (Consistency: Smooth). Stops turn amber as they finish (~30 s each at Quick); walk to finished stops meanwhile. **Cancel** stops the job; running it again resumes.
13. **Flicker:** generate the same route with Consistency → **Independent** and compare walking both; the Look list shows each one's warp error (lower is steadier).
14. **Precompute:** `python -m backend.scripts.precompute_route demo --presets autumn --size preview --stops 4` finishes and prints the mean warp error.
15. **Seamless walking:** on the demo street, face west and hold ↑ for ~10 s: the camera glides at a steady speed with no stop or pause at any pano, the year stays 2026, and walking stays smooth; release: it slows down onto a pano. A single tap moves one pano.
16. **Light between captures:** at a junction, click a *nearby capture* arrow (hover says so) onto a different day: the new pano arrives in the current colours/brightness and eases into its own over ~2 s, with no jump at the end of the step. Untick **⚙ → Smooth light between captures** and repeat: it changes straight away. Holding ↑ through a junction prefers a same-day capture.
17. **Task list:** click Sunlight, Snow and Film noir quickly (Quick quality): the pill says "+2"; click it: one is running (step N/M), the others are queued; **Cancel** one and it disappears (the backend job is cancelled). The top bar keeps one steady colour while the panorama moves.
18. **Earlier stages still work:** walking, years and compare, weather card, depth view (⚙ or `V`), Export, Local source.
19. **Checks:** `npm test`, `npm run lint`, `npm run typecheck`, `npm run build`, `pytest`.

## Known issues

**Data**
- `captured_at` is often local time labelled as UTC (+1–3 h in Helsinki). Stage 3 corrects it per sequence when the sun is visible (see Weather and sun below).
- Vector-tile IDs above 2^53 are corrupted; only Graph API IDs are fetched.
- Graph API latency grows with result count (about 1 s for 17 m, 7 s for 120 m), so queries stay small.
- The demo route's 2026 sequence is bike-mounted (cyclist in the nadir); Stage 6 can swap in another year.
- Rider mask: from an AI model, so a bag or part of an arm can be missed. Just under the walking path, where neither photo saw the street, a little of the rider can still show. Panos with depth but no `rig.png` fall back to fading a fixed area straight down.

**Depth and walking**
- Depth scale is calibrated to a 2.2 m camera height, not measured, so car-roof or head-height captures are slightly off (`depth.json` → `stats.scale`).
- Depth isn't computed while you walk: backend jobs wait until you've stood still for 1.2 s (the model shares the GPU with the browser). Off the precomputed route, a first continuous walk can use the proxy warp; when you stop, depth is queued for 4 panos along the street both ways. Precompute any route you'll demo (all 46 panos of the demo sequence near the route have depth).
- Walking far in one go can still pause if Mapillary is slow: the next 60 m link area is prefetched once you're 15 m from the current area's centre, and a query takes 1–7 s.
- Occluded areas seen badly by both panos can smear mid-step; both ends of a step are exact.
- Sky edges are blocky in the depth view (coarse SegFormer mask).

**Weather and sun**
- Weather is ERA5 reanalysis (a ~25 km grid, hourly), so it can disagree with the photo (2023 says 100% cloud with blue sky visible).
- The capture-time check needs a visible, blown-out sun: overcast or hazy skies (2017, 2021) stay unverified until the user picks. It tries up to 3 panos per sequence, runs only after 1.5 s standing still, and stores automatic results in memory only (manual choices in `localStorage`, Export into `meta.json`).
- Without Open-Meteo the time zone is guessed from longitude (no daylight saving) and marked "approx.".
- `suncalc` is pinned to 1.9.0 (2.x appeared two weeks ago with a new API).

**Time travel**
- Compare re-projects the other year through the current pano's depth, with a per-pair depth scale found by image matching (2021 at the 8-year spot needs 2.8×: cross-year SfM positions and monocular depth are both rough). Facades line up much better, but objects present in only one year still ghost, and wavy depth can ripple fine detail. Pairs where depth doesn't help fall back to the plain blend automatically.
- Depth scale for *walking* is still the 2.2 m ground calibration. The bike-mounted captures are tilted ~23°, which the backend doesn't level yet (calibration off by ~1.1×).
- Yaw corrections last only for the session and aren't saved to `meta.json`.
- "Nearby" arrows can cross into another capture year when no same-era pano is in that direction.

**Looks and tours**
- A look takes ~65 s (Standard) and occupies the single backend worker: depth jobs for new panos wait behind it, and a 20-stop tour holds the queue for ~20 min.
- Small objects (signs, cars, people) can still change between stops; the camera rig in the nadir is repainted too. No pole pass (plan) yet.
- Relighting is a shading composite + diffusion (no cast shadows); strong relights need strength ≥ 0.4, which also changes texture.
- Tours use per-pano depth and SfM positions (no fused route geometry, no IP-Adapter); colour lock measured no gain over warp-and-refine on 6 stops.
- Tour images come from `data/panos/<id>/equirect.jpg`, else Mapillary's 2048 px thumbnail fetched by the backend with the `.env` token.
- Nominatim allows ≤ 1 request/s and no search-as-you-type: the app searches on Enter only.
- A tour's "sun at capture time" is the first stop's (one sun for the whole route).

**UI and tooling**
- While comparing, the compare bar can cover a nav arrow when looking down; arrows are hidden when their ground point is off screen. ↑/↓ still walk.
- Year-count map dots appear only at zoom ≥ 15, once tiles load.
- The dev plugin can write to `data/panos/`; don't run Vite with `--host` on an untrusted network.
- Running `precompute_depth` for a pano the server is computing does redundant work (writes are atomic).
- The build warns about a chunk over 500 kB (three.js + MapLibre).

**Realism pass (6b)**
- The new depth blend (soft depth test + angle weights) looked about the same as the old blend in A/B frames on the demo street; what still doubles is mostly people who moved between captures, and objects whose depth differs between the two panos.
- The per-step depth ratio makes only small corrections on the demo street (0.96 / 1.04 on some steps, 1 on others); it acts only when it clearly improves agreement.
- The reveal shows brief stair-steps along rooflines (coarse sky edge in the depth map).
- Snow's sky stays blue at its sky strength (0.55); a stronger sky is a preset tweak (bump `STYLIZE_VERSION` if the prompt changes).
- Effects follow the depth map: fog and puddles can be off on thin poles and at the sky edge; particles are hidden by the current pano's depth only.
- Older weather looks (no `scope`) repaint everything; they stand in until remade. The demo route's tour looks are the older kind until `precompute_route` is run again.
- Not done (stretch, now in PLAN Stage 9): pose refinement by feature matching, free walking, Gaussian splatting.

## Decisions log

| Date | Decision | Why |
|---|---|---|
| 11-20 | Free services only; Mapillary + MapLibre/OpenFreeMap; Google dropped | No budget; Mapillary has exact timestamps, SfM poses, and CC-BY-SA |
| 11-20 | Compute on Apple Silicon MPS (M3 Pro 36 GB, teammate M5); Colab optional | Free; enough for SD1.5/ControlNet/IC-Light |
| 11-20 | No ethics approval for the user study; team's old panoramas not used | Owner's decisions |
| 11-20 | Single work track with staged hand-offs; Python 3.12 `.venv`, Node 22; repo `chronos-view-v2` | Anyone can pick up; owner already has `Chronos-View` |
| 11-20 | **Helsinki Market Square** (backup Berlin); demo route = sequence `nwixHmVg87G1YMDtRul9QI`, 20 stops, about 101 m | 8 years at several spots, reliable timestamps; Berkeley has no multi-year spots |
| 11-20 | Panos oriented by `computed_rotation`; the shader samples by world direction through per-pano `mat3` | Reproduces `computed_compass_angle` to 0.1°; bike captures are tilted 22°; two panos blend aligned |
| 11-20 | One `.env` at the repo root for Vite and the backend; `scripts/` has its own `package.json` | One config place; spike-only deps kept out of the app |
| 11-20 | `getLinks()` split from `getMetadata()`; 12 m nearest search, then wider; cached 60 m link areas | First image 5.3 s → 1.2 s; Graph latency scales with results |
| 11-20 | Links: sequence prev/next plus the best pano per 45° sector, closest in time | Arrows at junctions, same era when possible |
| 11-20 | Local source and Export via a Vite dev plugin (ID whitelist, atomic writes, attribution required) | Works with no backend |
| 11-20 | MapLibre worker set via `setWorkerUrl(…?url)` | Vite pre-bundling breaks MapLibre 6's worker lookup |
| 11-20 | Transitions are pure `frame(t)` functions; proxy walk pulled forward from Stage 4 | Testable; owner wanted natural walking early |
| 11-20 | Animate with 2K previews; full resolution streamed in about 4 MB strips per frame; step keys queued | An 8K upload blocked about 230 ms; holding ↑ walks smoothly |
| 11-21 | Year alignment: NCC of 2D gradient features (0–35° elevation, ±10° yaw), applied only if clearly better; stored per sequence | Median error 0.4–0.9°; SfM heading error is shared within a reconstruction |
| 11-21 | History = closest pano per year within 15 m, from the cached link area; multi-year dots from loaded tiles | No extra requests |
| 11-21 | Compare blends by plain direction; year switches glide with the proxy; footer credits both creators | The proxy hurt static alignment; CC-BY-SA attribution |
| 11-22 | Stages 1–2 approved; **Stage 4 before Stage 3** | Neither depends on the other; depth fixes walking smear and front-loads ML risk |
| 11-22 | Depth: Depth Anything V2 Metric-Outdoor Base on 10 views (8 × 100° horizontal, 2 × 110° poles), per-view log-scale aligned on overlaps, blended to 1024×512 | 2–3 s per pano; seam-free; recovers ±25% per-view scale errors in tests |
| 11-22 | SegFormer-B2 sky mask (sky = 650 m); ground calibration to a 2.2 m camera height | The model put sky at 30–70 m and the camera 5–8 m up (scale about 0.28 on every stop); SfM offsets are metric |
| 11-22 | `depth.png` 16-bit cm, decoded in the browser with `fast-png` | One format everywhere; browsers decode PNGs to 8 bits |
| 11-22 | Depth warp = displaced sphere meshes rendered to two targets and blended by edge weight | Exact at both ends; cheap per pixel |
| 11-22 | Depth source order: dev-plugin file → backend cache → job (upload the 2K preview) | Works offline once computed; no backend access to Mapillary needed |
| 11-22 | Warp mode chosen once per step with depth passed into `transitionTo`; shaders compiled with `compileAsync`; missing-file probes return 204 | Fixed bugs found in browser testing: never-used depth, a 367 ms first-step stall, console 404 noise |
| 11-23 | Backend depth jobs start only after 1.2 s without a step; depth PNGs decode in a Web Worker; neighbours' depth textures are uploaded ahead of use | Owner saw stutter: a depth job running mid-walk dropped frames (up to 100 ms), and each decode cost ~10 ms on the main thread. Now 60 fps with continuous walking |
| 11-23 | Link areas prefetched ahead of the walker (15 m from the area centre, centred 15 m further out); steps prefer a loaded area over one in flight | Walking paused 1–4 s on each new area query |
| 11-23 | Compare re-projects the other year through the current pano's depth × a per-pair scale, searched by gradient NCC against plain blending (the infinite-depth limit); yaw alignment runs at that scale | Raw depth + cross-year SfM made facades worse (2021 needed ~2.5×); the search picks 2.8× there and 1.19× for 2017, and falls back to plain when depth doesn't help |
| 11-24 | Stage 4 approved; Stage 3 built after it | Order swapped on 11-22 |
| 11-24 | Weather: Open-Meteo archive with `timezone=auto&timeformat=unixtime`, three days around the capture, forecast API for recent days; cached per ~1 km cell and day in memory and `localStorage` | Unambiguous instants; the zone name gives exact daylight saving via `Intl` (`utc_offset_seconds` doesn't); archive has no visibility |
| 11-24 | Capture-time check tests each reading of the timestamp (as recorded / local labelled UTC) for a clipped 1.5° sun core within 6° of where it puts the sun; decides only on ≥ 0.9 vs ≤ 0.5; per sequence | Blind sun detection failed on the demo spot (hazy blooms merge with the sky, bright clouds compete). The hypothesis test agrees with the Stage 0 spike: 2019 and 2023 are −3 h, 2024–2026 correct |
| 11-24 | UI redesign: panorama fills the window; mini-map in the top-right corner; details behind a dropdown, settings behind a menu; one activity pill for all background work; dark glass with an amber accent | Owner asked for a cleaner, less crowded UI that keeps a small map in view and shows running processes |
| 11-24 | Cheap weather effects (fog, rain, snow, grading, sky) and the Creative tab removed; the sun marker kept as an HTML overlay | Owner's decision: only the capture-time data is wanted; Stage 5 handles changing the look |
| 11-22 | `/looks` deferred to Stage 5; browser depth and the Colab notebook skipped | Depth on disk already covers the offline demo |
| 11-24 | Stage 3 approved (`stage-3`); owner asked for Stages 5 and 6 together | Owner's request |
| 11-24 | Looks: SD 1.5 fp16 + ControlNet Depth v1.1 with our own denoising loop (DPM-Solver++, 25 steps × strength), every Conv2d wrapped horizontally; 1536×768 default | 65 s on the M3 Pro, seamless; the loop gives per-step progress/cancel and the differential img2img Stage 6 needs |
| 11-24 | Relighting = depth-normal shading composited into the init image (the plan's fallback) instead of IC-Light | IC-Light needs another base model and is tuned for portraits; the composite gives opposite shading for opposite suns |
| 11-24 | Look params carry the sun in the pano's image frame; looks found again by exact params via `looks/index.json` | Backend needs no orientation; offline lookup without uploading images |
| 11-24 | Tours: one job per route × vibe × layer, stops in walking order, partial results published; route manifest in `data/routes/<id>.json` maps stops to look keys | Walk while it runs; frontend finds tour looks without recomputing params |
| 11-24 | Consistency: backward warp through both depth maps + SfM poses, differential img2img (covered 0.38, new areas at preset strength); default *Smooth* = warp only | Warp error 18.3 → 14.3 on 6 stops; colour lock 14.8 (no gain), kept optional |
| 11-24 | Skipped: IP-Adapter, fused route geometry, map waypoint clicks, pole pass | Scope; per-pano depth is the plan's fallback and already beats the baseline |
| 11-24 | Depth view moved from the top bar into ⚙ (still `V`) | Top bar got Looks and Tour; it must fit on one line |
| 11-28 | Light between captures: walk steps grade the incoming pano to the on-screen pano (per-channel mean/std transfer in linear light, gain 0.55–1.8, offset ±0.12), which relaxes to the identity over 2.2 s; only photo→photo or look→look, never years/compare. Junction links scored by distance + era penalty (same run 0, same day 2 m, other day 6–12 m) | Owner: the light and look change drastically when walking across paths. Stats are measured off the main thread (0.02 ms main-thread cost); held walk still 60 fps. Weather/season changes can't be removed by colour, only softened; the setting shows raw photos |
| 11-28 | Walking is motion, not timed steps: accelerate to 6.5 m/s, hold it through panos while ↑ is held, brake onto a pano on release (`transitions/walkMotion.ts`); the next pano's image and depth load mid-step; same-run links preferred (+25° penalty for other runs); next link area prefetched 6 m from the centre, 24 m ahead | Owner: walking still not seamless. Measured before: every step eased to zero speed, a pause at each pano, 2 s stall at an area edge, almost every step on the proxy (next depth not loaded in time). After: 8 s held walk with 0 still frames, constant speed, depth warp on every step, 60 fps |
| 11-28 | Activity pill opens a task list (running + queued, Cancel for looks and tours); rows update in place | Owner wanted to see queued looks; rebuilding rows each poll made Cancel clicks miss |
| 11-28 | Glass panels nearly opaque (0.9), blur without saturate | Owner saw the top bar's colour flicker: the 72% tint followed the moving panorama and Chrome sometimes skips backdrop filters over WebGL |
| 11-29 | Owner asked for all the improvements in IMPROVEMENTS.md (Stage 6b; the file was deleted once built, its unbuilt stretch ideas moved to PLAN Stage 9), which brings back weather effects, now only as part of a look and driven by depth | Weather looks read as a different place; the 11-24 decision removed screen-space overlays, not depth effects tied to a look |
| 11-29 | Walk at 1.6 m/s by default along Hermite curves; end direction overshoots the chord by half the deviation | 6.5 m/s felt like cycling; straight segments cornered at every pano; ending on the chord made the heading swing back (measured 12° overshoot on a 45° turn) |
| 11-29 | Looks drawn over the photo with detail transfer (look's low mip × photo / its low mip) | Keeps the real windows, signs and textures and makes strength a live slider; old stored looks benefit too |
| 11-29 | Weather presets made per region (differential diffusion with a depth strength map) + ControlNet Canny; `scope` param, left out of `to_dict` when unset | Real-model test on demo stop 3: the whole-picture Snow rebuilt the market and facades, the regions version kept them; old cache keys hold |
| 11-29 | Depth agreement fits only the A/B ratio | Fitting both scales ran to the upper bound (1.7×) on every step: larger depth hides parallax, so the error always shrinks |
| 11-29 | Body motion removed (owner didn't like it); turning with the street kept as its own ⚙ switch | Owner's request; turning is what keeps the view along a bending street |
| 11-29 | Rider mask `rig.png` from SegFormer on a view straight down, components touching the nadir; separate file next to depth, not a depth version bump | The depth model flattens the rider onto the ground, so depth can't find it, and comparing neighbouring photos matched plain street as well as the rider; a separate file needs no depth recompute and older depth works without it |
| 11-29 | Calmer UI: one card at a time (capture card hidden while Looks/Tour/⚙ is open), fold-outs for less-used settings, tour controls only with a route; the left column's height is limited in JS to stop above bottom elements that share its width | Owner: "make the UI less complicated", and the column covered the years bar at phone size; a fixed CSS max-height can't know the years bar's height (it changes with Compare and wrapping) |
| 11-29 | Years moved from a permanent bottom bar into the capture card (chips + Compare, hidden with one capture); the bottom bar is only the compare controls, shown while comparing, with × to close | Owner: the years bar made the screen cluttered; the card already shows the date, so the years belong next to it |
| 11-29 | Stage 6c planned: shared street geometry (SfM-calibrated depth, fused segment meshes) and shared looks (cross-frame attention, keyframes) before quick wins; pose refinement and splatting moved in from Stage 9 | Owner: looks on neighbouring panos look unrelated and walking pops; both come from each pano having its own depth and its own diffusion run, so quick fixes alone would only hide it |
| 11-29 | Stage 5b planned before 6c: looks move to Cloudflare Workers AI (FLUX.2 [klein] image editing, free daily quota, no card), cut to Snow, Rainy night and Cyberpunk night; prompt box, Light and Quality removed; the local SD loop stays only as the offline fallback; 6c's shared looks rewritten to use neighbour reference images instead of cross-frame attention | Owner: local looks take too long; keep three presets and get them right. Rejected: HF ZeroGPU (~3 calls/day), HF Inference credits (tiny), Gemini image (no dependable free API tier); Colab kept as fallback |
| 11-29 | Stage 6c Part B rebuilt around a shared appearance map: keyframe looks painted in order onto the fused street mesh (one owner keyframe per vertex, no averaging, no UV atlas), shared sky, then baked into a normal look file per stop | Owner's idea: the same building should wear the same look at every pano; it is consistent by construction, needs API calls only for keyframes (the free quota), and baking keeps the viewer and cache unchanged |
| 11-29 | Stages 5, 6 and 6b approved and tagged; Stage 6c Part A starts before 5b | Owner tried them and is happy with how they look; 6c is the improvement wanted most, and Part A needs no looks pipeline |
| 11-29 | Depth fitted to Mapillary's own reconstruction (`sfm_cluster` points) in the depth job, raw kept in `depth_raw.png`; walking measured by rendering both panos at the step's midpoint and taking optical-flow shift, not LPIPS or a depth gap | The spike showed our poses are already that reconstruction's poses but our depth was ~1.5× too short in its frame (parallax of the wrong size); flow measures the doubling a viewer sees, while a per-pixel depth gap overstated ground seen at a shallow angle |
| 11-29 | 5b default model klein-4b, not 9b; SD 1.5 img2img dropped from the spike | Pricing: ≈ 125 Neurons a look on 4b (≈ 80 a day free) vs ≈ 1,500 on 9b (≈ 6 a day); the SD img2img model page returns 404 |
| 11-29 | 5b and 6c run at the same time in two Claude sessions, both on `main` in the same folder (5b first ran in a worktree on `stage-5b`, merged and removed at the owner's request); each session edits only its own stage's files and doc sections and commits only its own files | Owner asked for both at once, then for all work on `main` |
| 11-29 | Walking measured by tracked corners (forward–backward checked), not dense flow; fused depth and a shared mesh not built | Dense flow on cobblestones reported ~1.7° where checked corners moved 0.66°; fusing neighbours halved their depth disagreement but didn't lower the doubling (0.81° vs 0.75°), so the remaining error isn't disagreement between depths |
| 11-29 | 5b spike: go on klein-4b; hosted looks wired in via a `LookParams.engine` field, not a provider switch; regions blend dropped for hosted looks | 8–22 s and 115 Neurons a look, no visible seam, Cyberpunk finally adds neon signs and Snow reads as a winter day (owner's two complaints); `engine` keeps old local looks (same params) from standing in for new ones; blending night facades back to the daylight photo would undo Rainy night |
| 11-24 | Dev store sends file contents raw (it JSON-encoded Buffers, which broke `depth.json`/`index.json` reads) | Bug found while testing offline looks |

## Next steps

1. **Stage 6c (one shared street), in progress** (plan and results in [PLAN.md](PLAN.md#stage-6c-one-shared-street-xl)).
   - Done: `backend/eval/walk_consistency.py` (mid-step doubling by tracked corners, pop area, slide), A1 (Mapillary's `sfm_cluster` reconstruction covers the demo route; our poses already match it) and A2 (depth fitted to its 3D points; the depth job does it, `precompute_depth --calibrate --all` upgrades stored depth). Demo route: doubling 3.94° → 0.75°, pop area 86% → 29%.
   - Tried and dropped: fusing neighbouring depths (they agree twice as well but the doubling didn't drop), so no fused mesh or `geometry` warp mode for now.
   - **Owner check:** restart the backend, reload the app, and hold ↑ from demo stop 1. Facades, the square and the lamp posts should slide and double much less mid-step than before. If something still pops, note where (it points at A6: per-pixel blending).
   - Then Part B (shared looks) on calibrated per-pano depth, after 5b's looks are approved.
2. **Stage 5b (hosted looks, three presets), in progress.** Done: spike (go), hosted looks in the app, three presets. Next, in order:
   - Owner checks the three looks in the app (`L` → Snow / Rainy night / Cyberpunk on the demo street).
   - Viewer fixes from PLAN 1b: neon glow and reflections for Cyberpunk, overcast grade and procedural snow cover for Snow, more realistic falling snow; rain particles may double the rain the model paints.
   - Tours with hosted looks: today each stop is made on its own (`warped` is ignored for `engine: hosted`); then send the warped neighbour as a reference image and composite. The demo route's old local Snow tour no longer shows (`sameVibe` needs `engine: hosted`): remake it (20 stops ≈ 2,300 Neurons).
   - The review sheet with the CLIP "not just a tint" check (`backend/eval/looks_sheet.py`).
3. Push `main` and the tags (`stage-5`, `stage-6`, `stage-6b`) when wanted.
4. Stage 7 (change highlighting) can reuse `pipeline/consistency.py`'s warp to compare years.
