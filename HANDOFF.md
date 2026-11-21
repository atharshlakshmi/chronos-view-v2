# HANDOFF: current status

Living document. Update it at the end of every stage (see the ritual in [CLAUDE.md](CLAUDE.md)).

## Current state

- **Stage:** Stage 0 complete, **waiting for approval** (then tag `stage-0` and start Stage 1).
- **Last updated:** 2026-11-20
- **What exists:**
  - `frontend/`: Vite 8 + TS 6 (strict) + three.js r187. It has a two-pane placeholder page, `core/{config,errors,geo,types}.ts`, `backend/client.ts` (health check, fails soft), ESLint, Prettier and Vitest (14 tests).
  - `backend/`: FastAPI with `/health` (reports the torch device, `mps` on the M3 Pro), device selection mps → cuda → cpu, the `pipeline/geo.py` mirror, and pytest (9 tests, including an MPS compute check).
  - `scripts/`: the coverage spike (TS) plus two Python visual-check tools.
  - `SPIKE_RESULTS.md`: the city ranking and decision.
  - `README.md`: setup and run.
- **City:** Helsinki, Market Square. The start location is in `.env.example` (and the owner's `.env`).

## Stage status

| Stage | Status | Tag |
|---|---|---|
| 0 Scaffold + coverage spike | done, awaiting approval | – |
| 1 Foundation | not started | – |
| 2 Time travel | not started | – |
| 3 Weather + sun | not started | – |
| 4 Backend + depth + walking | not started | – |
| 5 Relight + stylize | not started | – |
| 6 Consistency + precompute | not started | – |
| 7 Change highlighting | not started | – |
| 8 Evaluation + study | not started | – |
| 9 Extras | not started | – |

## How to test what exists (Stage 0)

1. `source .venv/bin/activate && pip install -r backend/requirements.txt`
2. `pytest` should report 9 passed. The single warning is a Starlette deprecation inside FastAPI's TestClient and is harmless.
3. `uvicorn backend.api.main:app --port 8000`. Open http://localhost:8000/health and check it shows `"device":"mps"`.
4. In a second terminal, run `cd frontend && npm install && npm run dev`, then open http://localhost:5173. You should see:
   - On the left: "Map", start `60.1679, 24.9553`, and "Mapillary token: set".
   - On the right: a dark viewer pane with "three.js r187" and "Backend: online (device: mps)".
   - At the bottom: the attribution bar.
5. Stop uvicorn and reload the page. It should show "Backend: offline (ML features disabled)", with the rest of the page unchanged.
6. `npm test` should report 14 passed, and `npm run lint` should be clean.
7. Optional: `cd scripts && npm install && npx tsx coverage_spike.ts` reprints the ranked table from cached tiles. `.venv/bin/python scripts/spike_contact_sheet.py "Helsinki centre"` writes `data/spike/sheets/Helsinki_centre_0.jpg`. In that image, the buildings should line up vertically across the 8 year rows.

## Known issues

- **Mapillary `captured_at` is often local time labelled as UTC** (per creator/camera). In the US this lands at night for 30–50% of spot panos; in Helsinki it causes +1–3 h shifts. Stage 3 needs a per-pano correction (stored time vs. stored time minus the local UTC offset, picked by sun/shadow direction), saved in `meta.json`. Details are in SPIKE_RESULTS.md.
- **Vector-tile image IDs above 2^53 are corrupted** when decoded (JS numbers). Stage 1 must use Graph API string IDs for anything it fetches. The vector-tile IDs are fine only for counting and drawing.
- The demo route's 2026 sequence is bike-mounted, so the cyclist's back is in the nadir. Stage 6 can swap in another year's sequence.
- `npm run build` warns about the 500 kB chunk size (three.js). Ignore it for now and code-split later.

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

## Next steps

1. Owner runs the manual test above and approves Stage 0, then commit and tag `stage-0`.
2. Stage 1: MapLibre and the coverage layer, the three.js pano viewer, `MapillaryPanoSource` (Graph API string IDs!), nav arrows, `LocalPanoSource` and export, and the error states.
