# How Chronos View works

A plain-language guide to what the app does and how. Setup is in [README.md](README.md); status and test steps are in [HANDOFF.md](HANDOFF.md).

## The idea

Walk down real streets in 360°, go back in time to see the same spot in earlier years, see the real weather and sun at the moment each photo was taken, and reimagine the street with AI (snow, a rainy night, a cyberpunk city) while keeping its buildings. Only free services are used:

| Service | Used for |
|---|---|
| **Mapillary** | Street-level 360° photos (CC BY-SA), and its 3D reconstruction of each street |
| **OpenFreeMap** / OpenStreetMap | The map, and place search (Nominatim) |
| **Open-Meteo** | Historical weather (CC BY 4.0) |
| Open AI models from **Hugging Face** | Depth maps, sky and rider detection (run on your Mac) |
| **Cloudflare Workers AI** (free tier) | Making looks (FLUX.2 [klein]) |

## The screen

The panorama fills the window and everything else floats over it:

| Where | What |
|---|---|
| Top left | The top bar (**Looks**, **Tour**, **Export**, ⚙), then a card with the capture date, weather and the other years photographed here (**Details** for the rest). Only one card is open at a time. |
| Top right | A small map (`M` makes it bigger). |
| Bottom left | A spinner while anything loads or computes; click it to see every task and cancel looks or tours. |
| Bottom centre | The compare bar, only while comparing two years. |
| Bottom right | Credits: photographer, licence and map. Always visible. |

Less-used settings are folded away (**Options** in Looks; **Walking options** and **Keyboard shortcuts** in ⚙), and the left column never overlaps anything below it.

## Features

### Looking around and walking

| Feature | What it does |
|---|---|
| Map | Green lines show 360° coverage; click one to open the nearest panorama. Violet dots mark places photographed in several years. |
| Look around | Drag, scroll or `+` `−` to zoom, arrow keys to turn. Every panorama is levelled and pointed north. The page address remembers the spot and view. |
| Walk | Click an arrow on the ground for one step, or hold ↑ to keep walking; letting go slows you onto the nearest panorama. Walking pace by default; **Shift + ↑** glides; **⚙ → Speed** picks Walk, Brisk or Glide. |
| Feel | A smooth path with no corner at each panorama, the view turning with the street, light motion blur while moving, and the rider under the camera hidden. All can be switched off in ⚙. |
| Same capture run | Walking stays on one capture run; when a step does cross to another, the new photo starts in the old one's colours and eases into its own. |
| Walking effect | **⚙ → Walking**: **Depth warp** (default, real parallax; needs depth for both panoramas, else that step uses the proxy), **Proxy warp** (flat ground and a stand-in wall) or **Crossfade**. |

### Time travel

| Feature | What it does |
|---|---|
| Years | The capture card lists every year photographed here; click one to jump there, still facing the same way (`[` `]`). |
| Compare | Shows two years at once: **Blend** with a slider or **Wipe** with a dividing line. Lined up automatically, re-projected through depth when that helps; nudge with `,` `.`. |

### Weather and sun

| Feature | What it does |
|---|---|
| Capture card | Weather, temperature, cloud, rain and wind when the photo was taken; local time, sunrise and sunset. |
| Sun ring | Marks where the sun was in the panorama (dashed if it had set). |
| Time check | Some cameras record local time as world time. The app checks which reading puts the sun where the photo shows it, and lets you choose by hand. |
| Depth view | `V` colours the panorama by distance: red near, blue far, dark sky. |

### Looks (AI styles)

Open with the wand or `L`. A look takes about **10 seconds**; it grows in over two seconds, ground and roofs first.

| Preset | What you see |
|---|---|
| **Snow** | An overcast winter day: grey sky, soft light, thick snow on the ground, roofs, cars and ledges, tyre tracks and footprints. |
| **Rainy night** | Street lamps and lit windows, wet cobbles reflecting the lights, umbrellas. |
| **Cyberpunk night** | Neon signs and shop boards on the buildings, billboards, cables overhead, steam and a smoggy sky. |

The moment you pick a look, the street takes on its mood (grey winter light, or a night sky) while the real look is made; the look then fades in over it. If no look can be made (no key, the day's quota used, offline), this lighter version stays and the card says so. **Weather effects** adds fog by real distance (a haze towards the horizon where depth isn't ready yet) and 3D falling snow or rain, hidden behind buildings. **Photo / Look** (`B`) switches between the original and the look. Looks are saved, so a spot shows its look at once next time, even offline.

### Tours

Open with the route button or `T`.

| Feature | What it does |
|---|---|
| Find a place | Searches OpenStreetMap (press Enter) and flies there. |
| Build a route | **Follow street** (along the street you face) or **Record my walk** (up to 25 stops). The **Helsinki Market Square** demo route (20 stops) ships with the app. |
| Look and Consistency | Pick a look (**Photo**, **Snow**, **Rainy night**, **Cyberpunk night**) and how it's made: **Shared street** (default; one look for the whole street, so a building looks the same from every stop) or **Independent** (each stop on its own). If the route already has that combination, it shows straight away, with how many stops are ready; if not, the card offers to make it. |
| Make … for all stops | Makes the picked combination for the whole route; finished stops turn amber on the map and can be walked while the rest are made. |
| Prev / Play / Next | Walks the route for you. |

### Saving and credits

**Export** saves the current panorama and its details to `data/panos/`; **⚙ → Imagery → Local** browses saved panoramas offline. The photographer and licence of every panorama on screen are always credited.

## Keys

| Key | Action | Key | Action |
|---|---|---|---|
| ↑ / `W` | Walk (hold to keep going) | `[` `]` | Previous / next year |
| ↓ / `S` | Walk back | `,` `.` | Nudge alignment in Compare |
| Shift + ↑ | Glide | `M` | Bigger / smaller map |
| ← → / `A` `D` | Turn | `V` | Depth view |
| `+` `−` | Zoom | `L` / `T` | Looks / Tour |
| Esc | Close ⚙, the task list or Compare | `B` | Photo / Look |

All settings are remembered after a reload. Without a Mapillary token the app shows the setup steps instead of a panorama.

## How it works

### Two parts

| Part | What it does | Without it |
|---|---|---|
| **Frontend** (the web page) | Map, viewer, walking, time travel, weather and sun | — |
| **Backend** (Python on your Mac) | Depth maps, rider masks, looks, tours | Stored depth and looks still show; other panoramas use the proxy warp; no new looks |

### Imagery

The chosen panorama loads first (low resolution, then full resolution a slice at a time so the screen never freezes). The panoramas within about 30 m load in the background and become the walking arrows, and the next area ahead loads as you near its edge.

### Depth maps

A depth map records how far away each point of the panorama is. The backend makes one in a few seconds:

1. Cuts the panorama into 10 ordinary photos and runs an AI depth model (**Depth Anything V2**) on each, then stitches them back seamlessly.
2. Finds the sky (**SegFormer**) and marks it as very far, and sets the scale from a 2.2 m camera height.
3. **Fits it to Mapillary's own 3D reconstruction.** Mapillary has already rebuilt each street from many photos: the camera positions the app uses come from it, together with thousands of 3D points on the buildings and ground. The AI's depth put facades about 1.5 times too close compared with those points, so every step showed far too much parallax. The fit corrects that, smoothly across the panorama. Where Mapillary has no reconstruction, the AI depth is used as it is.
4. Finds the **camera rig** (the rider, bike or car under the camera) and saves it as a mask.

Everything is saved next to the panorama, so it is made only once.

### Smooth walking

Each panorama is drawn as a 3D shell pushed out by its depth map and placed where it was taken; the camera moves between the two shells while they fade across. Per pixel, the app prefers the panorama that saw that spot from nearest, hides the rider so the other panorama's street shows instead, and keeps everything ready early (the next panorama and its depth load while you are still walking). Because the depth now agrees with Mapillary's reconstruction, things mid-step stay single instead of sliding apart into two copies: on the demo street the doubling dropped by about 80%.

### Looks

The backend sends the panorama with a written instruction ("turn this into an overcast winter day… keep every building and sign") to **FLUX.2 [klein]** on Cloudflare (free: about 85 looks a day), and asks twice (once turned halfway round) so there is no seam behind you. For **Snow**, the backend then puts the snow onto the real photo at full resolution: every building, window and sign stays the photo's own, toned to grey winter light, and only the snow the model painted on surfaces that face up (the street, roofs, ledges) and its grey sky come from the model. The model's picture is first lined up with the photo, because it comes back slightly squashed. The viewer shows that picture as it is and adds fog and falling snow or rain live in 3D. Each look is saved with what made it, so the same request is never made twice.

### Tours: one look for the whole street

If every stop got its own look, the same building would wear different snow at each stop. A **shared street** tour works like this instead:

1. Every fourth stop (and the last) is a **keyframe** and gets a real look from the AI. Each new keyframe is shown the look so far, as seen from its own spot, so the keyframes agree with each other.
2. Every stop's look is then **put together from the keyframes**: each surface takes its look from the keyframe that saw it from nearest, and the sky from the first keyframe. That choice depends only on where the surface and the keyframes are, not on where you stand, so a building gets the same pixels from every stop.
3. Some things only the stop itself sees well: the ground right under it, thin poles, hidden corners. A keyframe would smear them, so there the stop's own look shows, made with the shared street as its example so it matches.

**Warp error** measures how different two neighbouring stops look where they show the same thing (lower is steadier). On the demo route's Snow: 12.8 with each stop made on its own, 5.2 with the shared street (the plain photos themselves score 9.6, since captures differ).

### Weather, sun and years

Weather comes from **Open-Meteo**'s historical records for that place and hour; the sun's position is calculated from date, time and place. Different years are lined up by comparing edge shapes (window rows, rooflines) and, with depth, by re-projecting the other year as if taken from where you stand.

## What's saved, and where

| What | Where | Kept |
|---|---|---|
| Depth maps (fitted and raw), rider masks | `data/panos/<id>/` | Until the depth model changes |
| Mapillary reconstructions | `data/eval/sfm/` | Permanently (shared by nearby panoramas) |
| Exported panoramas | `data/panos/<id>/` | Permanently |
| Looks (also each tour stop's look) | `data/panos/<id>/looks/` | Until the look model or its instructions change |
| Routes and their looks | `data/routes/<id>.json` | Permanently (the demo route is part of the project) |
| Weather, capture-time choices, settings, searches | Browser storage (capture time also in `meta.json` on Export) | Until the browser clears it |
| AI models (~1 GB for depth) | Hugging Face cache in your home folder | Downloaded once |
| Panorama images | Fetched from Mapillary each time | Not saved |

## Limits today

| Area | Limit |
|---|---|
| Depth | Where Mapillary has no reconstruction, distances are estimated from a 2.2 m camera height and can be off. Objects right next to the camera (a lamp post beside the path) can still double a little mid-step. |
| Rider mask | Comes from an AI model, so a bag or bit of arm can be missed. |
| Weather | Historical weather covers a ~25 km area, so it can disagree with the photo; the time check needs a visible sun. |
| Compare | Things present in only one year (cars, people) show as ghosts. |
| Looks | About 85 a day on the free tier. The model sees the whole panorama at low resolution, so looks are soft up close, so looks are soft up close. Single looks from the Looks card are made per spot; only tours share one look along the street. |

**Coming next:** highlighting what changed between years. See [PLAN.md](PLAN.md).
