# chronos-view-v2

A time-travelling, weather-aware, restylable street explorer: a 2D map next to our own three.js 360° panorama viewer, built on free services only (Mapillary, MapLibre + OpenFreeMap, Open-Meteo, OpenStreetMap Nominatim) and open models run on your own GPU.

Status: Stages 0–6b approved (map, walking, time travel, weather, depth, AI looks, tours, realism pass). In progress: Stage 6c, one shared street geometry so walking stops popping and neighbouring looks match; and Stage 5b, looks made by a free hosted model (Cloudflare Workers AI) instead of the Mac, cut to three presets (Snow, Rainy night, Cyberpunk night). See [HANDOFF.md](HANDOFF.md) for the current state and [PLAN.md](PLAN.md) for the roadmap. Demo city: Helsinki Market Square (see [SPIKE_RESULTS.md](SPIKE_RESULTS.md)). For a plain-language tour of the features, read [HOW_IT_WORKS.md](HOW_IT_WORKS.md).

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

**Hosted looks (Stage 5b, optional for now):** make a free Cloudflare account (no card), open **AI → Workers AI → Use REST API**, copy the **Account ID** and create a **Workers AI API token**, and set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` in `.env`. The free tier gives 10,000 Neurons a day (a look is about 125). Only the backend sends requests; the token never reaches the browser.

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

# Optional: precompute route looks (resumable; --shard i/n splits across machines)
python -m backend.scripts.precompute_route --make-demo            # data/routes/demo.json
python -m backend.scripts.precompute_route demo --presets snow autumn
python -m backend.scripts.precompute_route demo --presets all --layers all --shard 1/2

# Stage 5b spike: hosted looks on demo stops 3, 8, 14 -> data/eval/spike_5b/<preset>.jpg
python -m backend.scripts.spike_hosted_looks
python -m backend.scripts.spike_hosted_looks --models klein-4b klein-9b --stops 3
```

The first depth request downloads two models from Hugging Face (about 500 MB: Depth Anything V2 Metric-Outdoor Base and SegFormer-B2), then each pano takes about 3–4 s on an M3 Pro. Results are cached in `data/panos/<id>/depth.png` (16-bit, centimetres) with `depth.json` next to it; timings go to `data/eval/timings.jsonl`.

The first **look** downloads Stable Diffusion 1.5 (fp16) and ControlNet Depth (about 2.6 GB). A look then takes about 65 s at 1536×768 (26 s at 1024×512) on an M3 Pro and is cached in `data/panos/<id>/looks/` (`<key>.jpg`, `<key>.json`, `index.json`). Tours write their route and the look for each stop to `data/routes/<id>.json`; warp errors per run go to `data/eval/tours.jsonl`. Tour stops not exported locally are fetched from Mapillary by the backend (2048 px, using the token in `.env`).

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

- **Layout:** the panorama fills the window. Top left: the top bar (Looks, Tour, Export, ⚙ settings) and the capture card (date, time, weather; **Details** opens the rest). Top right: the mini-map (expand with its button or `M`). Bottom: the activity pill (spinner while anything is loading or computing), the credits, and the compare bar while comparing.
- **Map:** green lines are Mapillary 360° coverage. Click near one to load the nearest pano. The amber cone shows where you're looking.
- **Viewer:** drag to look around, scroll to zoom. Keys (click the viewer first): ←/→ or A/D to turn, ↑/W and ↓/S to walk (Shift + ↑ glides), +/− to zoom.
- **Walk:** click the arrows on the ground, or hold ↑ to keep walking down the street. **⚙ → Walking** picks the transition: **Depth warp** (default: real parallax from backend depth), **Proxy warp** (flat ground + facade stand-in, no depth needed) or **Crossfade**. Depth warp falls back to the proxy for any step whose panos have no depth yet. Walking follows a smooth curve at a walking pace; **⚙ → Speed** (Walk / Brisk / Glide) and **⚙ → Walking options** (Turn with the street, Motion blur, Hide camera rig, Smooth light) set how it feels.
- **Depth:** **Details → Photo** shows the current pano's depth status. **⚙ → Depth view** (or `V`) colours the pano by distance (red near, blue far, dark sky).
- **Export:** saves the current pano (original JPEG + `meta.json` with attribution) to `data/panos/<id>/`.
- **⚙ → Imagery → Local:** browse exported panos offline (amber dots on the map).
- **Time travel:** the capture card lists every capture year at your spot as chips. Click a year to jump (the view direction stays). **Compare** opens a bar at the bottom that blends two years with a slider or a draggable **Wipe** split (× or `Esc` closes it). Keys: `[` `]` change year, `,` `.` nudge the alignment, `Esc` leaves compare. On the map, violet and pink dots mark spots with several capture years.
- **Capture card:** the real weather and sun at the capture hour (Open-Meteo), in local time, with a yellow sun marker in the viewer. The capture time is checked against the sun in the photo and can be overridden. Works without the backend.
- **Looks** (wand, `L`): pick a preset or type a prompt; the backend makes it with Stable Diffusion + ControlNet Depth, keeping the buildings. Weather presets (Snow, Rainy night, Autumn) change the ground, roofs and sky more than the walls, with ControlNet Canny holding the outlines (an extra ~0.7 GB download on the first one). The viewer draws the look over the photo: **Strength**, **Photo detail** and **Weather effects** (depth fog, falling snow or rain, wet ground with reflections) are live sliders. **Light** relights it for the sun at capture time or a sun you choose. **Photo / Look** (`B`) fades back. Looks are cached and show again instantly, offline too.
- **Tour** (route icon, `T`): **Find a place** (OpenStreetMap Nominatim, on Enter), build a route with **Follow street** or **Record my walk**, open the **Helsinki demo** route, then **Make … for all stops** (the current look, stop by stop; *Smooth* consistency warps each stop's look into the next to reduce flicker). **Prev / Play / Next** walk the route.
- The URL keeps the current pano and view, so a reload or a shared link reopens the same spot.
- **Backend status:** shown in the ⚙ menu (green dot when the FastAPI backend is reachable). With it, depth is computed for each pano you visit and its neighbours. Without it, depth already on disk is still used (via the dev server) and everything else works.

## 5. Coverage spike (Stage 0 tool)

```bash
cd scripts && npm install && npx tsx coverage_spike.ts
```

See [SPIKE_RESULTS.md](SPIKE_RESULTS.md) for the results and the Python visual-check scripts.

## Attribution and licences

- Imagery © Mapillary contributors, **CC-BY-SA 4.0**. Derived images (relit or stylized) inherit CC-BY-SA.
- Map data © OpenStreetMap contributors; tiles by OpenFreeMap.
- Weather data by [Open-Meteo.com](https://open-meteo.com/), **CC BY 4.0** (ERA5 reanalysis).
- Place search by [Nominatim](https://nominatim.org/), data © OpenStreetMap contributors (ODbL); used within its usage policy (≤ 1 request/s, no search-as-you-type).
- Hosted looks (Stage 5b): FLUX.2 [klein] by Black Forest Labs (4B: Apache 2.0), run on Cloudflare Workers AI; looks record the model used.
- Models: Stable Diffusion 1.5 (CreativeML OpenRAIL-M), ControlNet v1.1 Depth (lllyasviel), Depth Anything V2, SegFormer; downloaded from Hugging Face on first use. Looks record the source pano and its attribution in their `.json`.
