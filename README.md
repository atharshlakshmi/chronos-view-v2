# chronos-view-v2

A time-travelling, weather-aware, restylable street explorer: a 2D map next to our own three.js 360° panorama viewer, built on free services only (Mapillary, MapLibre + OpenFreeMap, Open-Meteo).

Status: **Stage 2** (time travel: year switching, blend and wipe compare). See [HANDOFF.md](HANDOFF.md) for the current state and [PLAN.md](PLAN.md) for the roadmap. Demo city: Helsinki Market Square (see [SPIKE_RESULTS.md](SPIKE_RESULTS.md)).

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
pytest                            # backend tests
```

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

- **Map (left):** green lines are Mapillary 360° coverage. Click near one to load the nearest pano. The green cone shows where you're looking.
- **Viewer (right):** drag to look around, scroll to zoom. Keys (click the viewer first): ←/→ or A/D to turn, ↑/W and ↓/S to walk, +/− to zoom.
- **Walk:** click the arrows on the ground, or hold ↑ to keep walking down the street.
- **Export:** saves the current pano (original JPEG + `meta.json` with attribution) to `data/panos/<id>/`.
- **Source → Local:** browse exported panos offline (amber dots on the map).
- **Time travel:** the "Years here" bar lists every capture year at your spot. Click a year to jump (the view direction stays). **Compare** blends two years with a slider or a draggable **Wipe** split. Keys: `[` `]` change year, `,` `.` nudge the alignment, `Esc` leaves compare. On the map, violet and pink dots mark spots with several capture years.
- The URL keeps the current pano and view, so a reload or a shared link reopens the same spot.
- **Backend badge:** shows whether the FastAPI backend is reachable. ML features arrive from Stage 4; the app works fully without it.

## 5. Coverage spike (Stage 0 tool)

```bash
cd scripts && npm install && npx tsx coverage_spike.ts
```

See [SPIKE_RESULTS.md](SPIKE_RESULTS.md) for the results and the Python visual-check scripts.

## Attribution and licences

- Imagery © Mapillary contributors, **CC-BY-SA 4.0**. Derived images (relit or stylized) inherit CC-BY-SA.
- Map data © OpenStreetMap contributors; tiles by OpenFreeMap.
- Weather data by Open-Meteo (from Stage 3).
