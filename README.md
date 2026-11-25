# chronos-view-v2

A time-travelling, weather-aware, restylable street explorer: a 2D map next to our own three.js 360° panorama viewer, built on free services only (Mapillary, MapLibre + OpenFreeMap, Open-Meteo).

Status: **Stage 3** done (weather and sun at capture time; Stages 0–2 and 4 approved). Stage 5 (ML vibes) is next. See [HANDOFF.md](HANDOFF.md) for the current state and [PLAN.md](PLAN.md) for the roadmap. Demo city: Helsinki Market Square (see [SPIKE_RESULTS.md](SPIKE_RESULTS.md)). For a plain-language tour of the features, read [HOW_IT_WORKS.md](HOW_IT_WORKS.md).

## Requirements

- macOS on Apple Silicon (MPS) is the primary target. Linux/NVIDIA (`cuda`) and `cpu` also work.
- Node 22, Python 3.12

## 1. Get a Mapillary token (free, no card)

1. Sign up at [mapillary.com](https://www.mapillary.com).
2. Go to Dashboard → **Developers** → **Register application**. Any name works; tick read access.
3. Copy the **Client Token** (it starts with `MLY|`). Don't use the client secret.

## 2. Configure

```bash
cp .env.example .env
# edit .env: set VITE_MAPILLARY_TOKEN=MLY|...
```

`.env` is gitignored. The frontend reads only `VITE_*` variables, and the backend reads the rest.

## 3. Backend (FastAPI)

```bash
python3.12 -m venv .venv          # once
source .venv/bin/activate
pip install -r backend/requirements.txt
uvicorn backend.api.main:app --reload --port 8000
# http://localhost:8000/health  ->  {"status":"ok","device":"mps",...}
pytest                            # backend tests (fake models, no downloads)

# Optional: precompute depth for the demo route (resumable; skips cached panos)
python -m backend.scripts.precompute_depth --demo-route
```

The first depth request downloads two models from Hugging Face (about 500 MB: Depth Anything V2 Metric-Outdoor Base and SegFormer-B2), then each pano takes about 3–4 s on an M3 Pro. Results are cached in `data/panos/<id>/depth.png` (16-bit, centimetres) with `depth.json` next to it; timings go to `data/eval/timings.jsonl`.

**MPS notes:** `PYTORCH_ENABLE_MPS_FALLBACK=1` (set by the backend) lets ops MPS lacks run on the CPU. Set `CHRONOS_DEVICE=cpu` to rule MPS out when debugging. `CHRONOS_DEPTH_MODEL` switches to the Large model (sharper, about 3× slower).

## 4. Frontend (Vite + TypeScript + three.js)

```bash
cd frontend
npm install
npm run dev        # http://localhost:5173
npm test           # Vitest
npm run lint       # ESLint
npm run build      # typecheck + production build
```

### Using the app

- **Layout:** the panorama fills the window. Top left: the top bar (Export, Depth view, ⚙ settings) and the capture card (date, time, weather; **Details** opens the rest). Top right: the mini-map (expand with its button or `M`). Bottom: the years bar, the activity pill (spinner while anything is loading or computing) and the credits.
- **Map:** green lines are Mapillary 360° coverage. Click near one to load the nearest pano. The amber cone shows where you're looking.
- **Viewer:** drag to look around, scroll to zoom. Keys (click the viewer first): ←/→ or A/D to turn, ↑/W and ↓/S to walk, +/− to zoom.
- **Walk:** click the arrows on the ground, or hold ↑ to keep walking down the street. **⚙ → Walking** picks the transition: **Depth warp** (default: real parallax from backend depth), **Proxy warp** (flat ground + facade stand-in, no depth needed) or **Crossfade**. Depth warp falls back to the proxy for any step whose panos have no depth yet.
- **Depth:** **Details → Photo** shows the current pano's depth status. **Depth view** (the layers icon, or `V`) colours the pano by distance (red near, blue far, dark sky).
- **Export:** saves the current pano (original JPEG + `meta.json` with attribution) to `data/panos/<id>/`.
- **⚙ → Imagery → Local:** browse exported panos offline (amber dots on the map).
- **Time travel:** the "Years here" bar lists every capture year at your spot. Click a year to jump (the view direction stays). **Compare** blends two years with a slider or a draggable **Wipe** split. Keys: `[` `]` change year, `,` `.` nudge the alignment, `Esc` leaves compare. On the map, violet and pink dots mark spots with several capture years.
- **Capture card:** the real weather and sun at the capture hour (Open-Meteo), in local time, with a yellow sun marker in the viewer. The capture time is checked against the sun in the photo and can be overridden. Works without the backend.
- The URL keeps the current pano and view, so a reload or a shared link reopens the same spot.
- **Backend status:** the dot on the ⚙ button is green when the FastAPI backend is reachable (details in the menu). With it, depth is computed for each pano you visit and its neighbours. Without it, depth already on disk is still used (via the dev server) and everything else works.

## 5. Coverage spike (Stage 0 tool)

```bash
cd scripts && npm install && npx tsx coverage_spike.ts
```

See [SPIKE_RESULTS.md](SPIKE_RESULTS.md) for the results and the Python visual-check scripts.

## Attribution and licences

- Imagery © Mapillary contributors, **CC-BY-SA 4.0**. Derived images (relit or stylized) inherit CC-BY-SA.
- Map data © OpenStreetMap contributors; tiles by OpenFreeMap.
- Weather data by [Open-Meteo.com](https://open-meteo.com/), **CC BY 4.0** (ERA5 reanalysis).
