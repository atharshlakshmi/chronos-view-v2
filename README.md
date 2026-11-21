# chronos-view-v2

A time-travelling, weather-aware, restylable street explorer: a 2D map next to our own three.js 360° panorama viewer, built on free services only (Mapillary, MapLibre + OpenFreeMap, Open-Meteo).

Status: **Stage 0** (scaffold and coverage spike). See [HANDOFF.md](HANDOFF.md) for the current state and [PLAN.md](PLAN.md) for the roadmap. Demo city: Helsinki Market Square (see [SPIKE_RESULTS.md](SPIKE_RESULTS.md)).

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

The page shows the map pane (left) and the viewer pane (right). The viewer pane has a backend status line, which says *offline* when the backend isn't running. The frontend never waits on the backend.

## 5. Coverage spike (Stage 0 tool)

```bash
cd scripts && npm install && npx tsx coverage_spike.ts
```

See [SPIKE_RESULTS.md](SPIKE_RESULTS.md) for the results and the Python visual-check scripts.

## Attribution and licences

- Imagery © Mapillary contributors, **CC-BY-SA 4.0**. Derived images (relit or stylized) inherit CC-BY-SA.
- Map data © OpenStreetMap contributors; tiles by OpenFreeMap.
- Weather data by Open-Meteo (from Stage 3).
