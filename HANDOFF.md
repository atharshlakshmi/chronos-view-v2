# HANDOFF: current status

Living document; update at the end of every stage (ritual in [CLAUDE.md](CLAUDE.md)). Last updated 2026-11-22.

## Status

| Stage | Status | Tag |
|---|---|---|
| 0 Scaffold + coverage spike | approved | `stage-0` |
| 1 Foundation | approved | `stage-1` |
| 2 Time travel | approved | `stage-2` |
| 4 Backend + depth + walking (done before 3) | approved | `stage-4` |
| 3 Weather + sun | **in progress** | – |
| 5–9 | not started | – |

Tags are local only (not pushed). City: **Helsinki Market Square**; start location in `.env.example`.

## What exists

- **Map:** MapLibre (OpenFreeMap dark), Mapillary 360° coverage, marker and heading cone, multi-year spot dots.
- **Viewer:** three.js 360° viewer levelled by SfM rotation; nav arrows (sequence prev/next plus the best pano per 45° sector); URL hash restores pano and view.
- **Walking:** the camera moves the real SfM offset. The **Walk** dropdown picks Depth warp (default), Proxy warp or Crossfade. Depth warp falls back to the proxy when either pano lacks depth. Holding ↑ walks continuously.
- **Sources:** Mapillary and Local (`data/panos/` via a Vite dev plugin); Export writes there.
- **Time travel (Stage 2):** a "Years here" timeline, year switching that keeps the view direction, and Compare (blend or wipe) with automatic yaw alignment and a manual nudge.
- **Depth (Stage 4):** `DepthProvider` loads depth from disk → backend cache → a backend job, for the current pano and its neighbours. Also a **Depth view** toggle (`V`) and a depth status line.
- **Backend:** FastAPI with a single-worker job queue, `/depth`, `/jobs`, timings in `data/eval/timings.jsonl`, and `scripts/precompute_depth.py`. Depth is already computed for all 20 demo stops on the owner's Mac (gitignored).
- **Tests:** 86 Vitest, 22 pytest (fake models).

## How to test (Stage 4)

Setup:
- `uvicorn backend.api.main:app --port 8000`
- `cd frontend && npm run dev`, then open http://localhost:5173
- Optional: `python -m backend.scripts.precompute_depth --demo-route` (the first run downloads about 500 MB of models, then 3–4 s per pano)

1. **Status:** the badge says "Backend: online (mps)" and the info panel says "Depth: ready (stored)".
2. **Depth view (`V`):** red is near and blue far, with dark sky; poles stand out from the facades. Turn around: no seam.
3. **Depth walk:** tap ↑ down the bike lane. Near poles slide past faster than the buildings, and the crossing stripes stay straight. The console shows `[walk] depth 3.1 m` (verbose level).
4. **Compare modes:** with Proxy warp, near objects stretch mid-step; Crossfade dissolves without moving. The choice survives a reload.
5. **Fresh pano:** click a street off the route. The status goes "queued", then "computing NN%", then "ready"; `curl localhost:8000/jobs` lists the job.
6. **Fallback:** stop the backend. Within about 15 s the badge shows offline. Depth already on disk still warps; new panos use the proxy. No console errors. Restarting the backend resumes depth.
7. **Smoothness:** worst frame 16.8 ms on depth steps (Chrome), including the first.
8. **Earlier stages still work:** years, compare and wipe, export, Local source, the no-token banner (`VITE_MAPILLARY_TOKEN= npm run dev`).
9. **Checks:** `npm test`, `npm run lint`, `npm run build`, `pytest`.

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
| 11-22 | `/looks` deferred to Stage 5; browser depth and the Colab notebook skipped | Depth on disk already covers the offline demo |

## Next steps

1. Owner approves Stage 4, then tag `stage-4`. Push `main` and the tags when wanted.
2. Stage 3:
   - Open-Meteo archive client.
   - Sun position in the pano frame (fix the timestamps first).
   - Historical and Creative tabs.
   - Effects: depth-based fog, rain/snow, grading, sun marker.
