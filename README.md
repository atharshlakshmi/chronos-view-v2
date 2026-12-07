# chronos-view-v2

**#VibeWalk** (this repo's app; code name `chronos-view`). Walk real streets in 360°, travel between capture years, see the weather and sun when each photo was taken, and restyle the street with AI. A 2D map sits next to our own three.js panorama viewer. Built on free services only: Mapillary, MapLibre + OpenFreeMap, Open-Meteo, Nominatim, Hugging Face models and the Cloudflare Workers AI free tier.

- What the app does and how: [HOW_IT_WORKS.md](HOW_IT_WORKS.md)
- Status, test steps and known issues: [HANDOFF.md](HANDOFF.md)
- Roadmap: [PLAN.md](PLAN.md) · Demo city choice: [SPIKE_RESULTS.md](SPIKE_RESULTS.md) (Helsinki Market Square)

## Requirements

macOS on Apple Silicon (MPS) first; Linux/NVIDIA (`cuda`) and `cpu` also work. Node 22, Python 3.12.

## 1. Keys (free, no card)

```bash
cp .env.example .env      # gitignored; the frontend reads only VITE_* variables
```

- **Mapillary** (required): sign up at [mapillary.com](https://www.mapillary.com) → Dashboard → **Developers** → **Register application** (read access). Put the **Client Token** (`MLY|…`, not the secret) in `VITE_MAPILLARY_TOKEN`.
- **Cloudflare Workers AI** (for new looks): free account → **AI → Workers AI → Use REST API**. Put the **Account ID** in `CLOUDFLARE_ACCOUNT_ID` and a **Workers AI API token** in `CLOUDFLARE_API_TOKEN`. 10,000 Neurons a day free (a look ≈ 115). Only the backend uses it.

## 2. Backend (FastAPI)

```bash
python3.12 -m venv .venv && source .venv/bin/activate
pip install -r backend/requirements.txt
uvicorn backend.api.main:app --reload --port 8000   # http://localhost:8000/health
pytest                                              # fake models, no downloads or network
```

The first depth request downloads Depth Anything V2 and SegFormer (~500 MB); a pano then takes ~3–4 s on an M3 Pro, plus a fit to Mapillary's 3D reconstruction. Everything is cached under `data/` (see [HOW_IT_WORKS.md](HOW_IT_WORKS.md#whats-saved-and-where)).

Optional precomputing (resumable):

```bash
python -m backend.scripts.precompute_depth --demo-route        # depth for the 10 demo stops
python -m backend.scripts.precompute_depth --calibrate --all   # fit stored depth to Mapillary's reconstruction
python -m backend.eval.walk_consistency                        # measure mid-step doubling on the demo route
python -m backend.scripts.spike_hosted_looks                   # side-by-side look sheets (uses quota)
```

`PYTORCH_ENABLE_MPS_FALLBACK=1` is set by the backend; `CHRONOS_DEVICE=cpu` rules MPS out when debugging; `CHRONOS_DEPTH_MODEL` picks the Large depth model.

## 3. Frontend (Vite + TypeScript + three.js)

```bash
cd frontend && npm install
npm run dev                                   # http://localhost:5173 (landing page: /landing/)
npm test && npm run lint && npm run build     # Vitest, ESLint, typecheck + build
```

Without the backend the app still runs: stored depth and looks show, new ones can't be made.

## Attribution and licences

- Imagery © Mapillary contributors, **CC-BY-SA 4.0**; looks are derivatives and inherit it.
- Map data © OpenStreetMap contributors; tiles by OpenFreeMap. Place search by Nominatim (ODbL), ≤ 1 request/s, no search-as-you-type.
- Weather by [Open-Meteo.com](https://open-meteo.com/), **CC BY 4.0** (ERA5).
- Looks: FLUX.2 [klein] 4B by Black Forest Labs (Apache 2.0) on Cloudflare Workers AI; older local looks: Stable Diffusion 1.5 (CreativeML OpenRAIL-M) + ControlNet v1.1. Depth Anything V2 and SegFormer from Hugging Face. Each look's `.json` records its source pano, attribution and model.
- Coverage spike (Stage 0 tool): `cd scripts && npm install && npx tsx coverage_spike.ts`.
