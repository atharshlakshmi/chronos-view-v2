# HANDOFF: current status

Living document. Update it at the end of every stage (see the ritual in [CLAUDE.md](CLAUDE.md)).

## Current state

- **Stage:** Stage 1 complete, **waiting for approval** (then tag `stage-1`). Stage 0 is tagged `stage-0`.
- **Last updated:** 2026-11-20
- **What exists:**
  - `frontend/`: the working Stage 1 app. Its main parts:
    - **Map:** MapLibre with the OpenFreeMap dark style, the Mapillary 360° coverage layer, a marker and a heading cone.
    - **Viewer:** three.js 360° viewer (drag, scroll and keyboard), with panos levelled by their Mapillary SfM rotation.
    - **Navigation:** nav arrows built from sequence prev/next plus the best pano per 45° sector.
    - **Walking transitions:** the camera moves the real SfM distance between panos, which are re-projected onto a proxy scene (ground plane + facade cylinder) and crossfaded, so the ground streams past with parallax. Holding ↑ walks continuously. Map jumps use a short crossfade. The map marker glides along.
    - **Sources:** `MapillaryPanoSource` and `LocalPanoSource` (via a Vite dev plugin), with a source switcher.
    - **Export:** writes to `data/panos/<id>/`.
    - **UI:** info panel, attribution, toasts, setup banner, backend badge, and a URL hash that restores the pano and view on reload.
    - **Tests:** 57 Vitest tests.
  - `backend/`: unchanged since Stage 0 (`/health` only).
  - `scripts/`, `SPIKE_RESULTS.md`, `README.md`: as in Stage 0.
- **City:** Helsinki, Market Square. The start location is in `.env.example` (and the owner's `.env`).

## Stage status

| Stage | Status | Tag |
|---|---|---|
| 0 Scaffold + coverage spike | approved | `stage-0` |
| 1 Foundation | done, awaiting approval | – |
| 2 Time travel | not started | – |
| 3 Weather + sun | not started | – |
| 4 Backend + depth + walking | not started | – |
| 5 Relight + stylize | not started | – |
| 6 Consistency + precompute | not started | – |
| 7 Change highlighting | not started | – |
| 8 Evaluation + study | not started | – |
| 9 Extras | not started | – |

## How to test what exists (Stage 1)

Setup: `cd frontend && npm install && npm run dev`, then open http://localhost:5173. Optionally start the backend in another terminal with `source .venv/bin/activate && uvicorn backend.api.main:app --port 8000`.

1. **First load:** a Market Square pano appears in about 1–2 s, labelled "Preview, sharpening…", and turns sharp ("Full resolution", 7680×3840).
   - The horizon is level and lamp posts are vertical. This 2026 bike capture is tilted 22° in the raw image; SfM levelling corrects it.
   - The map shows green 360° coverage lines, with dots from zoom ~16.5, and a green marker whose cone points where you look.
2. **Look around:** drag in the viewer (the scene follows the cursor), scroll to zoom (30°–100° FOV), or use the keys:
   - ←/→ or A/D to turn (hold Shift for big steps)
   - +/− to zoom
   The cone on the map rotates and narrows or widens to match.
3. **Walk:**
   - Click the white arrows on the ground, or press ↑/W (forward) or ↓/S (back) with the viewer focused.
   - Each step is a smooth 0.5–1.1 s glide: the ground and nearby objects (scooters, lamp posts) slide past with parallax, and the map marker moves along.
   - **Hold ↑**: you keep walking down the street without pauses between steps, and stop after releasing.
   - Bright arrows follow the capture sequence; dimmer ones are nearby captures (junctions or other sequences).
   - About 0.25 s after you stop, the image sharpens to full resolution without any stutter.
   - Clicking the map elsewhere dissolves to the new pano (no motion).
4. **Click the map:**
   - On a green line, the nearest pano loads in about 1–2 s.
   - In an empty block, a toast appears: "No 360° panos within N m. Green lines show Mapillary 360° coverage."
5. **Info and attribution:** the top-left panel shows capture time (UTC), heading, creator, size, ID and a Mapillary link. The footer always shows "Imagery: © <creator> / Mapillary, CC-BY-SA 4.0 · Map: …", and the map's corner shows the OSM/OpenFreeMap and Mapillary credits.
6. **Export:** click **Export**. A toast should say "Saved to data/panos/<id>/", and that folder should contain `equirect.jpg` (the original JPEG) and `meta.json`, which includes `attribution`, `license`, `pose` and `links`. The source menu shows "Local (n)".
7. **Local:** switch Source to **Local**. The exported pano reloads from disk, amber dots on the map mark exported panos, and arrows link exported panos to each other. Kill your network connection and it still works.
8. **Reload restores:** the URL hash (`#src=…&pano=…&yaw=…&pitch=…&fov=…`) brings back the same pano and view.
9. **No token:** stop the dev server and run `VITE_MAPILLARY_TOKEN= npm run dev`. A "Mapillary token needed" banner appears with the steps, Mapillary is disabled in the menu, and the app falls back to Local if anything has been exported.
10. **Backend badge:** "Backend: online (mps)" when uvicorn runs, "Backend: offline" otherwise. Nothing else changes either way.
11. **Checks:** `npm test` (57 passed), `npm run lint`, and `npm run build`. Backend: `pytest` (9 passed).

## Known issues

- **Mapillary `captured_at` is often local time labelled as UTC** (per creator/camera). In the US this lands at night for 30–50% of spot panos; in Helsinki it causes +1–3 h shifts. The info panel shows the raw value as UTC. Stage 3 needs a per-pano correction (stored time vs. stored time minus the local UTC offset, picked by sun/shadow direction), saved in `meta.json`. Details are in SPIKE_RESULTS.md.
- **Vector-tile image IDs above 2^53 are corrupted** when decoded. The app only *draws* tiles; every fetched ID comes from the Graph API as a string.
- **"Nearby" arrows can cross into another capture year** (the link builder prefers the closest-in-time capture per direction, but uses another era if that's all there is). Stage 2 adds explicit year control.
- The walking warp uses a *proxy* scene (flat ground 2.2 m below the camera, facades 12 m away, open sky), not real depth. Objects far from that shape (e.g. a building 40 m away, or a car close by) can smear slightly mid-step; both ends of a step are exact. Stage 4's depth-warp replaces the proxy with real depth.
- Arrows are hidden when their ground point is off screen (e.g. zoomed in or looking up). Look down or zoom out to see them; ↑/↓ still walk.
- The demo route's 2026 sequence is bike-mounted, so the cyclist's back is in the nadir. Stage 6 can swap in another year's sequence.
- Graph API latency grows with result count (about 1 s for a 17 m box, 7 s for 120 m in Market Square), so searches stay small (see decisions).
- The dev plugin (`/__chronos/panos`) can write to `data/panos/`. Vite binds to localhost only; don't run `npm run dev -- --host` on an untrusted network.
- `npm run build` warns about the 500 kB chunk size (three.js + MapLibre). Code-split later if needed.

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

## Next steps

1. Owner runs the manual test above and approves Stage 1, then tag `stage-1` (and push once the GitHub remote exists).
2. Stage 2: `sources/history.ts` (captures within 10–15 m from other sequences, grouped by year), year selector, multi-year map highlight, yaw refinement (horizon-band cross-correlation), scrub slider with `uMix` plus wipe mode. Building blocks already exist: `uPanoB/uRotB/uMix` in the shader and SfM rotations for alignment.
