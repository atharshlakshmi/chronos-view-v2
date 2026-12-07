# #VibeWalk: Technical Report

Each feature below covers the problem, how it works, the models and APIs it uses, and the results. Setup is in [README.md](README.md); a plain-language guide is in [HOW_IT_WORKS.md](HOW_IT_WORKS.md).

---

## 1. Overview

**#VibeWalk** (code name `chronos-view`) is a time-travelling, weather-aware, restylable street explorer: a 2D map beside our own 360° viewer. A landing page (`/landing/`) introduces it with real shots from the app. Users can:

- **walk** real streets with smooth 3D (depth-warped) transitions instead of a jump cut;
- see the street **without the photographer** under the camera;
- **restyle** the street with AI looks that stay consistent as you walk;
- **time-travel** between capture years at the same spot;
- see the **weather and sun** at the moment each photo was taken.

**Constraint:** free services and open models only. **Demo location:** Helsinki Market Square (8 capture years; panoramas ~3.1 m apart).

### Tech stack

| Layer | Technology |
|---|---|
| Frontend | Vite + TypeScript + **three.js**, custom GLSL shaders |
| Map | **MapLibre GL** + **OpenFreeMap**; **Nominatim** search |
| Backend | Python 3.12 + **FastAPI**, job queue |
| ML runtime | PyTorch + Hugging Face, on Apple Silicon (`mps`), also `cuda` / `cpu` |
| Hosted AI | **Cloudflare Workers AI** free tier |

### Data sources and models

| Source / model | Used for |
|---|---|
| **Mapillary API v4** (CC BY-SA 4.0) | 360° photos, camera poses, 3D point reconstruction (`sfm_cluster`) |
| **OpenFreeMap / OSM**, **Nominatim** | Map tiles, place search |
| **Open-Meteo** (ERA5, CC BY 4.0) | Historical hourly weather |
| `suncalc` | Sun position |
| **Depth Anything V2** Metric Outdoor Base | Metric depth |
| **SegFormer-B2** (ADE20K) | Sky mask, rider/bike/car mask |
| **LaMa** (big-lama, Apache-2.0) | Inpainting the street under the rider |
| **FLUX.2 [klein] 4B** on Workers AI | Image-to-image looks |
| CLIP | Automatic review of looks (evaluation only) |

---

## 2. System architecture

### 2.1 The big picture

```mermaid
flowchart LR
  subgraph SRC["Free data sources"]
    MAPI["Mapillary API v4<br/>360° photos, poses,<br/>3D point reconstruction"]
    OFM["OpenFreeMap + Nominatim<br/>map tiles, place search"]
    OME["Open-Meteo<br/>historical weather"]
  end

  subgraph FE["Frontend: browser (TypeScript + three.js)"]
    MAP["2D map<br/>coverage, years, routes"]
    SRCS["Pano source<br/>metadata, orientation, links"]
    PRE["Preloader<br/>decode + upload next panos"]
    VIEW["360° viewer<br/>depth meshes + GLSL shaders"]
    WALK["Walking<br/>depth warp or original jump"]
    TT["Time travel<br/>years, compare"]
    WX["Weather + sun card"]
    LOOKC["Looks controller<br/>pick, borrow, follow you"]
    TOURC["Tours + demos"]
  end

  subgraph BE["Backend: FastAPI + job queue (Python)"]
    DEPTH["Depth job<br/>Depth Anything V2 + SegFormer<br/>fitted to Mapillary 3D points"]
    RIG["Rig mask<br/>SegFormer looking down"]
    NADIR["Rider removal<br/>neighbours' photos + LaMa"]
    LOOK["Look job<br/>FLUX.2 klein on Workers AI"]
    SNOW["Snow-on-photo composite"]
    BORROW["Borrowed looks<br/>bake from styled neighbours"]
    TOUR["Shared-street tour<br/>keyframes + bake"]
  end

  CF["Cloudflare Workers AI<br/>FLUX.2 klein 4B"]
  STORE[("data/panos/id/<br/>depth, rig, nadir, looks<br/>(cache, made once)")]

  OFM --> MAP
  MAPI --> SRCS
  OME --> WX
  MAP --> SRCS --> VIEW
  SRCS --> PRE --> VIEW
  VIEW --> WALK
  VIEW --> TT
  LOOKC --> VIEW
  TOURC --> WALK

  MAPI -- "sfm_cluster points" --> DEPTH
  DEPTH --> RIG --> NADIR
  DEPTH --> NADIR
  LOOK <--> CF
  LOOK --> SNOW
  NADIR -- "clean photo" --> LOOK
  LOOK --> BORROW
  LOOK --> TOUR

  DEPTH --> STORE
  NADIR --> STORE
  SNOW --> STORE
  BORROW --> STORE
  TOUR --> STORE
  STORE -- "depth.png, nadir.png, looks" --> VIEW
```

**Design rule:** the frontend never blocks on the backend. Without it, stored depth and looks still show and walking uses a simpler warp.

### 2.2 Arriving at a panorama

```mermaid
flowchart TD
  A["Arrive at a panorama<br/>(arrow click, held key, map click, demo)"] --> B["Show photo at once<br/>(preloaded bitmap, or 2048 px preview,<br/>then full-res streamed in strips)"]
  B --> C["Level and orient<br/>(Mapillary computed_rotation)"]
  C --> D["~300 ms: preload neighbours<br/>ahead, behind, other links, one more each way<br/>(≤ 8 decoded, ahead/behind uploaded to GPU)"]
  C --> E{"Depth stored?"}
  E -- yes --> F["Load depth.png in a worker"]
  E -- no --> G["After 1.2 s standing still:<br/>backend depth job (~3 s)"]
  G --> F
  F --> H{"This pano + a neighbour<br/>within 12 m have depth?"}
  H -- yes --> I["Rider removal job<br/>nadir.png (~5 s)"]
  I --> J["Viewer lays the street<br/>over the rider"]
  C --> K{"A look is on?"}
  K -- yes --> L["~1.5 s: look follows you<br/>borrow for ahead / behind / left / right<br/>(else make with a reference)"]
  C --> M["Weather + sun<br/>Open-Meteo at capture hour, suncalc"]
  F --> N["Ready to walk with<br/>depth warp"]
  D --> N
```

### 2.3 Backend request flow

```mermaid
flowchart LR
  REQ["POST /depth, /nadir,<br/>/looks, /looks/borrow, /tours"] --> KEY["Cache key =<br/>sha1(image, op, params, model version)"]
  KEY --> HIT{"Already stored?"}
  HIT -- yes --> RET["Return stored file"]
  HIT -- no --> Q["Job queue<br/>(same key while running = same job)<br/>gpu lane / light lane"]
  Q --> RUN["Run pipeline<br/>progress + cancel"]
  RUN --> SAVE["Save file + JSON provenance<br/>(model, version, attribution)"]
  SAVE --> RET
```

---

## 3. Panorama data and viewer

**Load Mapillary panoramas fast, level them exactly, and link them into a walkable graph.**

| Step | How |
|---|---|
| Coverage | Mapillary vector tiles on the map; a click finds the nearest pano (small Graph API query). |
| Fast first image | Metadata first, links in the background: **5.3 s → 1.2 s**. |
| Progressive loading | 2048 px preview, then full resolution uploaded in strips (no frame stalls). |
| Orientation | Mapillary's `computed_rotation` levels each pano and points it north (within **0.1°**). |
| Links | Previous/next in the capture run, plus the best pano per 45° sector (side streets). |

---

## 4. Depth maps

**Predict the distance of every pixel, then correct it with Mapillary's own 3D reconstruction.** Walking, rider removal and looks all build on this.

```mermaid
flowchart LR
  P["Equirect panorama"] --> V["Render 10 perspective views<br/>8 around the horizon (100° FOV)<br/>+ straight up + straight down (110°)<br/>518 × 518 px each"]
  V --> D["Depth Anything V2<br/>Metric Outdoor Base<br/>(metres per view)"]
  V --> S["SegFormer-B2 ADE20K<br/>sky mask"]
  D --> A["Planar depth → ray distance;<br/>align view scales on overlaps<br/>(least squares in log space)"]
  A --> B["Blend back into one<br/>1024 × 512 equirect<br/>(seamless at the edges and poles)"]
  S --> B
  B --> G["Scale: ground = 2.2 m<br/>below the camera"]
  G --> C["Fit to Mapillary sfm_cluster<br/>~32k 3D points"]
  C --> O["depth.png (16-bit, cm; 65000 = sky)<br/>depth_raw.png, depth.json"]
  B --> R["Rig mask: SegFormer looking<br/>straight down → rig.png"]
```

- **10 views:** depth models expect ordinary perspective photos, so the 360° image is split, predicted per view, and blended back without seams.
- **Sky** is stored as "very far" so it never moves with parallax.
- **Calibration (the big win):** Mapillary's reconstruction has ~32,000 3D points per street, and our camera poses match it exactly. But the AI depth put facades **~1.5× too close**, so steps showed too much parallax. We fit a robust, direction-dependent correction to those points per pano. No reconstruction → the 2.2 m ground scale is kept.
- **Speed:** ~3 s per pano, only after standing still 1.2 s, cached.

### Results

Measured by rendering each step's midpoint through both panos' depth and tracking corners. **Doubling** = median shift (ghosting); **pop area** = share shifted > 1°.

| Demo route | Doubling | Pop area |
|---|---|---|
| Raw AI depth | 3.94° | 86% |
| **Calibrated** | **0.75° (−81%)** | **29% (−66%)** |
| Calibrated, denser 3.1 m route | **0.43°** | **7.6%** |

Tried, no gain: edge snapping, the Large model (also 2× slower), straightening facades.

---

## 5. Smooth walking

**Move a virtual camera through two 3D reconstructions of the street, so walking has real parallax.**

| Mode | What it does |
|---|---|
| **Depth warp** (ours) | Each pano is a 3D shell shaped by its depth, at its real position. The camera glides between them while they blend. |
| **Original (jump)** | Mapillary's own transition (from the MapillaryJS source): instant jump, ~267 ms dissolve, no motion. |

```mermaid
flowchart TD
  K["Arrow click / held key"] --> P["Pick link in view direction<br/>(stays on the same capture run)"]
  P --> R{"Depth for both panos?"}
  R -- yes --> DW["Depth warp"]
  R -- no --> PX["Proxy warp fallback<br/>(flat ground + walls)"]
  DW --> M["Two displaced sphere meshes<br/>512 × 256 vertices, at real poses"]
  M --> CAM["Camera moves on a Hermite curve<br/>(no corner at each pano)"]
  CAM --> BL["Per-pixel blend in the shader:<br/>soft depth test, angle weights,<br/>rider pixels ≈ 0 weight,<br/>A/B depth-ratio agreement"]
  BL --> CM["Colour match: grade incoming pano<br/>to the screen, relax over 2.2 s"]
  CM --> FX["Turn with the street (0.3 s ease)<br/>+ motion blur post-pass while moving"]
  FX --> ARR["Arrive: next step already preloaded"]
```

| Technique | Solves | How |
|---|---|---|
| **Displaced meshes** | Parallax | A 512×256 sphere per pano, vertices pushed out to their depth. |
| **Blend weights** | Ghosting | Per pixel, prefer the pano that saw the surface nearest and most head-on; soft depth test; rider pixels ~0 weight; A/B depth ratio fitted so meshes agree. |
| **Smooth path** | Corners at panos | Hermite curves; held keys cruise through panos. |
| **Turn with the street** | Walking sideways round bends | View follows the path with signed angles (left bends were missed before: a 0–360° difference read a small left turn as ~360°), eased over 0.3 s. Peak turn **65 → 33°/s**; jumps at panos **31 → ≤ 2°/s**. |
| **Colour match** | Exposure jumps | Incoming pano graded to the screen (mean/std transfer), easing back over 2.2 s. |
| **Motion blur** | Small artefacts | Post pass, only while moving. |
| **Preloading** | Waiting per step | Next panos decoded ahead (≤ 8), the two likeliest already on the GPU; depth decoded in a worker. |
| **Dynamic resolution** | Slow machines | Pixel ratio drops when frames exceed 24 ms, recovers after. |

### Results

| Metric | Before | After |
|---|---|---|
| Step start latency | ~42 ms | **~15 ms (next frame)** |
| Depth-warp steps (54-step test) | — | **54/54, 0 fallback** |
| Frame rate | — | **60 fps** |
| Mid-step doubling | 3.94° | **0.43°** |
| Dropped frames at panos (demos) | 1 per step | **0** (next step started at once, not on a timer) |

---

## 6. Removing the rider underneath

**The photos were taken by a cyclist with the camera overhead. Panos a few metres away saw that ground with nobody on it, so we reproject their pixels onto it and fill gaps with LaMa.**

```mermaid
flowchart TD
  IN["Panorama + depth + rig mask<br/>+ same-sequence neighbours ≤ 12 m with depth"] --> AL["1. Line up neighbours<br/>refine_pose: match fine ground texture<br/>25–60° below horizon,<br/>nudge ±2 m / ±7.5°; drop if correlation below 0.25"]
  AL --> OC["2. Find the whole rider<br/>rig mask (SegFormer)<br/>+ pixels this photo shows that<br/>lined-up neighbours saw as street"]
  OC --> GP["3. Ground plane at the measured<br/>camera height (1.9–2.1 m typical)"]
  GP --> RP["4. Reproject neighbours onto it<br/>nearest neighbour wins, occlusion checked,<br/>never their own rider or within 35° of their nadir;<br/>smooth local colour gain"]
  RP --> FILL["5. Fill what no neighbour saw<br/>LaMa, in a top-down view<br/>(Telea if LaMa can't load)"]
  FILL --> CHK{"6. check_patch (top-down):<br/>inpainted share, tint, foreign objects,<br/>brightness, seam"}
  CHK -- pass --> OUT["nadir.png<br/>(RGBA rows from v = 0.55 down, 2048 wide)"]
  CHK -- fail --> FB["Fallback: LaMa fills the rider area<br/>from the street around it"]
  FB --> OUT
  OUT --> V["Viewer lays it over the photo<br/>(still and while walking)"]
  OUT --> LK["Backend uses the clean photo<br/>for every new look and tour"]
```

| Component | Model / method | Notes |
|---|---|---|
| Rig mask | **SegFormer-B2** looking straight down | Misses helmets seen from above, hence step 2. |
| Missed riders | Disagreement with lined-up neighbours | Found helmets, a car roof, a painted grey disc. |
| Inpainting | **LaMa** (~0.6 s) | Continues cobbles and road lines; run top-down so nothing stretches. |

Tried and dropped: a fixed mask per sequence, SegFormer/SAM segmenting the rider from above.

### Results

| Set | Result |
|---|---|
| Demo route (21 panos) | **All from neighbours, rider pixels left: 0, seam 1.08** (no visible edge) |
| Off-route (28 panos) | 10 from neighbours, 18 filled by LaMa, rider left ≈ 0 |
| Corner route (21 panos, two turns) | 14 from neighbours, 7 filled from the street around by LaMa, rider left ≈ 0, seam 1.34 |
| Cost | ~5 s per pano, background, made once |

---

## 7. AI looks

**Send the panorama with an instruction to FLUX.2 [klein] and get back the same street restyled.**

| Group | Presets |
|---|---|
| Photographic | **Snow**, **Rainy night**, **Cyberpunk night**, **Sunlight**, **Autumn**, **Film noir** |
| Painted | **Watercolour**, **Oil painting**, **Ukiyo-e**, **Pixel art** |
| Your own | Any typed description, wrapped in "keep every building and sign" |

```mermaid
flowchart TD
  U["User picks a preset or types a look"] --> IG["Instant grade in the viewer<br/>(colour, brightness, sky tone,<br/>fog, falling snow/rain) within 1 frame"]
  U --> ST{"Stored look for<br/>these exact params?"}
  ST -- yes --> SHOW
  ST -- no --> CLEAN["Clean photo<br/>(rider removed with nadir.png)"]
  CLEAN --> RES["Downscale to 480 × 240 (2:1)<br/>(model input under 512 px)"]
  RES --> C1["Call 1: FLUX.2 klein 4B<br/>prompt + image (+ reference image)"]
  RES --> C2["Call 2: same pano rolled by 180°"]
  C1 --> SEAM["Join the two → no seam behind you"]
  C2 --> SEAM
  SEAM --> SN{"Snow?"}
  SN -- yes --> COMP["Snow-on-photo composite<br/>at photo resolution (≤ 4096 px)"]
  SN -- no --> SAVE
  COMP --> SAVE["Save look .jpg + .json<br/>(params, model, attribution)"]
  SAVE --> SHOW["Viewer fades the look in over the grade<br/>+ live 3D weather effects"]
```

- **API:** Cloudflare Workers AI REST (`@cf/black-forest-labs/flux-2-klein-4b`).
- **No seam:** a second call on the pano rolled by half fixes the wrap-around edge.
- **Prompts** say what to change and what to keep. Painted presets ask for real brush strokes ("not a photograph"). Falling snow, rain and fog are left out: the viewer draws them in 3D.
- **Snow on the real photo:** the model's buildings come back soft, so for Snow we keep the photo's sharp buildings and take only snow and sky from the model:
  1. **Register** the model's image to the photo (it comes back ~4% squashed).
  2. **Tone** the photo to overcast light.
  3. Model's **snow only on up-facing surfaces** (from depth), so posts and walls stay the photo.
  4. **Sky** colour from the look.
  5. **Fill holes** the model left around objects.
- **Viewer effects:** fog by real distance, 3D falling snow/rain, glow on lights at night.
- **Cached** by exact parameters + model version; stored looks work offline.

### Results

| Metric | Value |
|---|---|
| Time per look | ~10 s (8–22 s) |
| CLIP review | All 10 presets pass (e.g. Snow 0.90 photo / 0.91 snowy, Rainy night 1.00) |
| Typed "a foggy autumn morning" | Foggy, layout kept, 8 s |

---

## 8. Consistent looks while walking

**Looks made separately disagree, so walking showed one look swapping for another. Four techniques make neighbours match.**

```mermaid
flowchart LR
  A["Pano with a look"] --> F["Look follows you<br/>(ahead, behind, left, right)"]
  F --> B{"Borrow possible?<br/>styled neighbours ≤ 30 m<br/>see ≥ 30% of the view"}
  B -- yes --> BW["Borrowed look<br/>bake through depth, no AI call (~3 s)"]
  B -- no --> MR
  MR["Make with a reference<br/>neighbour's look warped into this view<br/>sent as a 2nd image + its sky kept"]
  BW --> W["Walking look → look:<br/>carry the previous look onto surfaces<br/>it saw, fade into own look over ~1 s"]
  MR --> W
```

| Technique | How | Cost |
|---|---|---|
| **Borrowed looks** | Each surface takes its colour from the nearby styled pano that saw it closest (via depth). | No AI call, ~3 s |
| **Neighbour as reference** | The neighbour's look, warped into this view, is sent as a second image: "match its style and sky". | One AI call |
| **One sky per area** | Borrowed and referenced looks reuse their source's sky. | Free |
| **Carry across the step** | Mid-step, the next pano shows the look you're leaving, then fades to its own over ~1 s. | Live, 60 fps |
| **Look follows you** | Panos ahead, behind, left and right get the look in the background. | Borrow first |

### Results (look change per step, 0–255)

| | Snow | Watercolour |
|---|---|---|
| Separate looks | 17.7 | 16.3 |
| **With these techniques** | **11.7 (−34%)** | **7.6 (−53%)** |
| Sky only | 7.5 → 1.5 | 6.4 → 1.4 |

Snow is limited by design: its buildings are each pano's own photo, and the photos alone differ by 15.9.

---

## 9. Tours: one look for a whole street

**Make a few real AI looks (keyframes) and build every stop's look from them, so a building looks the same from every stop.**

```mermaid
flowchart LR
  R["Route (stops with poses)"] --> K["Keyframes: every 4th stop + last<br/>each gets a real AI look,<br/>shown the street's look so far as reference"]
  K --> BK["Bake each stop through depth:<br/>each surface from the keyframe that saw it closest;<br/>sky from the first keyframe"]
  BK --> OWN["Where keyframes saw a surface over 2× farther<br/>(near ground, thin poles):<br/>the stop's own look, made with the shared view as reference"]
  OWN --> OUT["Normal look files + route manifest<br/>stops published as they finish"]
```

Routes come from **Follow street**, **Record my walk** or place search. The app now offers only the shared street (owner's choice); separate looks per stop remain an evaluation baseline.

| Demo route, Snow | Warp error (lower = steadier) |
|---|---|
| Plain photos (floor) | 9.6 |
| Separate looks per stop | 12.79 |
| **Shared street** | **5.17** |

---

## 10. Time travel

**Switch capture years at the same spot, facing the same way; compare two years by blend or wipe.**

| Part | How |
|---|---|
| Finding years | Nearby panos of other years from data already loaded. |
| Alignment | Gradient images of the facades and rooflines, matched by **normalised cross-correlation** over yaw. |
| Compare | **Blend** or **Wipe**; with depth, the other year is re-projected from where you stand. |
| Result | Median yaw error **0.4–0.9°**. |

---

## 11. Weather and sun

**Show the real weather and sun position at capture time.**

| Part | How |
|---|---|
| Weather | **Open-Meteo** archive at the capture hour (conditions, temperature, cloud, rain, wind). |
| Sun | `suncalc`: sun direction and height in the capture card (the ring in the view was removed on request). |
| Time check | Cameras often store local time as UTC. We test each time offset against the visible sun and keep the one that matches, automatically. Found captures **3 h off**. |

---

## 12. Demos

Three one-click demos walk the **same 20 steps** at the same pace (~20 s) for a fair comparison:

| Demo | Shows |
|---|---|
| **Our walk** | Depth warp, rider removed, colours matched, preloaded |
| **Our walk in Snow** | The same, with one shared Snow look (Photo detail 20%, so cobbles show through) |
| **The original** | Mapillary's cut, rider visible |

Routes: **Street** (one straight street) and **Corner** (the same capture run turning off Pohjoisesplanadi, across the Esplanadi and along Eteläesplanadi: two turns, to show lighting staying consistent). Result on both: 20/20 depth-warp steps, 60 fps, no dropped frame at any pano. Corner's shared Snow tour: warp error 7.68 (Street: 7.17).

---

## 13. Engineering principles

| Principle | How |
|---|---|
| **Free only** | Mapillary, OpenFreeMap, Nominatim, Open-Meteo, open models, Workers AI free tier. |
| **Fail soft** | Every missing piece (no depth, no keys, offline) degrades with an explanation. |
| **Compute once** | Results cached by image + operation + params + model version. |
| **Never stall walking** | Backend jobs wait until you stand still; decoding in workers; uploads in strips. |
| **Attribution** | Mapillary creator + licence, OSM and Open-Meteo on screen and in saved files. |
| **Tested** | Vitest, pytest with fake models, plus our own evaluation scripts. |

---

## 14. Key numbers

| Feature | Headline |
|---|---|
| Depth calibration | Doubling **3.94° → 0.75° (−81%)**; pop area **86% → 29%** |
| Smooth walking | Steps start **next frame (~15 ms, was ~42 ms)**; **60 fps** |
| Turning | Peak turn **65 → 33°/s** |
| Rider removal | **0 rider pixels** left on all 21 demo stops |
| Looks | **~10 s** per look; 10 presets + typed; all pass CLIP review |
| Looks while walking | **−34% (Snow), −53% (Watercolour)** change per step |
| Shared tours | Warp error **12.79 → 5.17** |
| Time travel | Alignment **0.4–0.9°** |
| First image | **5.3 s → 1.2 s** |

---

## 15. Limitations and future work

**Limitations**
- Without a Mapillary reconstruction, depth can be ~1.5× off; objects right beside the camera can double slightly.
- The street under the rider is softer than the photo; LaMa fills are invented. Detached shadows stay.
- Looks are made at low resolution, so they're soft up close (Snow avoids this).
- Weather comes from a ~25 km grid.
- Mid-step, things that moved between two photos (trams, people) can show twice, and near-against-far edges stretch.
- Snow settles only where the model painted it: car roofs, bench seats and tent tops often stay bare.

**Future work**
- **Change highlighting** between years (segmentation, ignoring cars and people).
- Layered depth to see behind poles; handling moving cars and people.
- Sharper looks from tiled views.
- A user study: depth warp vs the original jump.
