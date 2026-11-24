# HANDOFF: current status

Living document; update at the end of every stage (ritual in [CLAUDE.md](CLAUDE.md)). Last updated 2026-11-24.

## Status

| Stage | Status | Tag |
|---|---|---|
| 0 Scaffold + coverage spike | approved | `stage-0` |
| 1 Foundation | approved | `stage-1` |
| 2 Time travel | approved | `stage-2` |
| 4 Backend + depth + walking (done before 3) | approved | `stage-4` |
| 3 Weather + sun | **done, awaiting approval** | – |
| 5 Vibes (ML relighting) | next | – |
| 6–9 | not started | – |

Tags are local only (not pushed). City: **Helsinki Market Square**; start location in `.env.example`.

## What exists

- **Map:** MapLibre (OpenFreeMap dark), Mapillary 360° coverage, marker and heading cone, multi-year spot dots.
- **Viewer:** three.js 360° viewer levelled by SfM rotation; nav arrows (sequence prev/next plus the best pano per 45° sector); URL hash restores pano and view.
- **Walking:** the camera moves the real SfM offset. The **Walk** dropdown picks Depth warp (default), Proxy warp or Crossfade. Depth warp falls back to the proxy when either pano lacks depth. Holding ↑ walks continuously.
- **Sources:** Mapillary and Local (`data/panos/` via a Vite dev plugin); Export writes there.
- **Time travel (Stage 2):** a "Years here" timeline, year switching that keeps the view direction, and Compare (blend or wipe) with automatic yaw alignment and a manual nudge.
- **Depth (Stage 4):** `DepthProvider` loads depth from disk → backend cache → a backend job, for the current pano and its neighbours. Also a **Depth view** toggle (`V`) and a depth status line.
- **Weather and sun (Stage 3):** a **Weather & sun** panel (top right). **Historical** shows Open-Meteo weather and the sun at the capture hour, in local time, with a sun marker and light rain/snow/fog effects from the weather code. **Creative** has Clear/Rain/Fog/Snow, Golden hour/Twilight/Night and a time-of-day slider. A per-sequence **capture-time check** compares the sun in the photo with the two readings of the timestamp; the user can override it, and Export saves it as `timeCorrection` in `meta.json`. No backend needed.
- **Backend:** FastAPI with a single-worker job queue, `/depth`, `/jobs`, timings in `data/eval/timings.jsonl`, and `scripts/precompute_depth.py`. Depth is already computed for all 20 demo stops on the owner's Mac (gitignored).
- **Tests:** 112 Vitest, 22 pytest (fake models).

## How to test (Stage 3)

Setup: `cd frontend && npm run dev`, then open http://localhost:5173 (the backend is optional; start it for depth-based fog). The default spot is Market Square, with 7 years.

1. **Historical:** the panel shows the weather (e.g. 2026: "Mainly clear, 11.4 °C"), the local time with its UTC offset, the sun's height and direction, sunrise/sunset, cloud, precipitation and wind. The Open-Meteo credit is in the panel and the footer.
2. **Sun marker:** turn towards the sun's bearing (shown in the panel) and look up to its height. The yellow ring sits on the visible sun in 2019, 2024, 2025 and 2026.
3. **Capture-time check:** stand still for about 2 s on each year. 2019 and 2023 say the camera stored local time and correct by −3 h (the weather and sun update); 2024–2026 say the recorded time matches; 2017 (overcast) and 2021 (hazy) say the photos can't tell. Change **Capture time** by hand: the marker moves, and the choice is remembered for that sequence after a reload.
4. **Effects toggles:** untick **Weather effects** and **Sun marker**: the view is exactly the photo (the effects pass is skipped).
5. **Creative:** Rain, Fog and Snow each change the scene; clicking the active one clears it. Golden hour, Twilight and Night move the clock to that time on the capture day and re-light the scene. Dragging the time slider moves the sun marker and changes the light by sun height.
6. **Modes stay separate:** set Creative to Fog + Night, switch to Historical (no grade, no fog), then back to Creative (Fog + Night again).
7. **Depth fog:** with Fog on, far buildings fade before near cobbles (needs depth; the info panel says "Depth: ready").
8. **Smoothness:** with Rain on, walk with ↑: still 60 fps (worst frame 16.8 ms headless).
9. **Offline weather:** block `open-meteo.com` (DevTools → Network → block request domain): the panel says "Weather unavailable", the local time is marked "approx.", the sun marker still works.
10. **Export:** export a pano whose time was corrected; `data/panos/<id>/meta.json` has `"timeCorrection": {"hours": -3, ...}`.
11. **Earlier stages still work:** walking (depth warp), years, compare and wipe, depth view (`V`: effects are hidden while it's on), Local source.
12. **Checks:** `npm test`, `npm run lint`, `npm run build`, `pytest`.

## Known issues

**Data**
- `captured_at` is often local time labelled as UTC (+1–3 h in Helsinki). Stage 3 needs a per-pano correction saved in `meta.json` (see SPIKE_RESULTS.md).
- Vector-tile IDs above 2^53 are corrupted; only Graph API IDs are fetched.
- Graph API latency grows with result count (about 1 s for 17 m, 7 s for 120 m), so queries stay small.
- The demo route's 2026 sequence is bike-mounted (cyclist in the nadir); Stage 6 can swap in another year.

**Depth and walking**
- Depth scale is calibrated to a 2.2 m camera height, not measured, so car-roof or head-height captures are slightly off (`depth.json` → `stats.scale`).
- Depth isn't computed while you walk: backend jobs wait until you've stood still for 1.2 s (the model shares the GPU with the browser). Off the precomputed route, a continuous walk therefore uses the proxy warp; depth catches up when you pause. Precompute any route you'll demo.
- Walking far in one go can still pause if Mapillary is slow: the next 60 m link area is prefetched once you're 15 m from the current area's centre, and a query takes 1–7 s.
- Occluded areas seen badly by both panos can smear mid-step; both ends of a step are exact.
- Sky edges are blocky in the depth view (coarse SegFormer mask).

**Weather and sun**
- Weather is ERA5 reanalysis (a ~25 km grid, hourly), so it can disagree with the photo (2023 says 100% cloud with blue sky visible).
- The capture-time check needs a visible, blown-out sun: overcast or hazy skies (2017, 2021) stay unverified until the user picks. It tries up to 3 panos per sequence, runs only after 1.5 s standing still, and stores automatic results in memory only (manual choices in `localStorage`, Export into `meta.json`).
- Without Open-Meteo the time zone is guessed from longitude (no daylight saving) and marked "approx.".
- Effects are cheap screen-space approximations: no wet reflections, no snow on the ground, no lit windows at night. Without depth, the sky is guessed from bright, bluish pixels above the horizon.
- While walking, fog uses the starting pano's depth until the step ends.
- `suncalc` is pinned to 1.9.0 (2.x appeared two weeks ago with a new API).

**Time travel**
- Compare re-projects the other year through the current pano's depth, with a per-pair depth scale found by image matching (2021 at the 8-year spot needs 2.8×: cross-year SfM positions and monocular depth are both rough). Facades line up much better, but objects present in only one year still ghost, and wavy depth can ripple fine detail. Pairs where depth doesn't help fall back to the plain blend automatically.
- Depth scale for *walking* is still the 2.2 m ground calibration. The bike-mounted captures are tilted ~23°, which the backend doesn't level yet (calibration off by ~1.1×).
- Yaw corrections last only for the session and aren't saved to `meta.json`.
- "Nearby" arrows can cross into another capture year when no same-era pano is in that direction.

**UI and tooling**
- The timeline can cover a nav arrow when looking down; arrows are hidden when their ground point is off screen. ↑/↓ still walk.
- Year-count map dots appear only at zoom ≥ 15, once tiles load.
- The dev plugin can write to `data/panos/`; don't run Vite with `--host` on an untrusted network.
- Running `precompute_depth` for a pano the server is computing does redundant work (writes are atomic).
- The build warns about a chunk over 500 kB (three.js + MapLibre).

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
| 11-22 | Stages 1–2 approved; **Stage 4 before Stage 3**; depth fog moved to Stage 3 | Neither depends on the other; depth fixes walking smear and front-loads ML risk |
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
| 11-24 | Effects are one full-screen pass over the rendered view (HalfFloat target), driven by plain `EffectParams`; skipped when neutral; Historical never grades the photo | Works for sphere, depth-warp and compare rendering alike; 60 fps with rain while walking; the photo already shows the real light |
| 11-22 | `/looks` deferred to Stage 5; browser depth and the Colab notebook skipped | Depth on disk already covers the offline demo |

## Next steps

1. Owner approves Stage 3, then tag `stage-3`. Push `main` and the tags when wanted.
2. Stage 5 (vibes: ML relighting and stylization) uses the Stage 3 sun direction (`weather/sun.ts`) and the Creative prompt field.
