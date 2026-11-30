# How Chronos View works

A plain-language guide to what the app does and how. For setup see [README.md](README.md); for project status see [HANDOFF.md](HANDOFF.md).

**Contents:** [The idea](#the-idea) · [The screen](#the-screen) · [Features](#features) · [Keys](#keys) · [Settings](#settings-) · [How it works](#how-it-works) · [What's saved](#whats-saved-and-where) · [Test checklist](#test-checklist) · [Limits](#limits-today)

## The idea

Chronos View lets you walk down real streets in 360° and go back in time to see how the same spot looked in earlier years. For each photo it shows the real weather and sun at the moment it was taken, and it can reimagine the street with AI (snow, a rainy night, a watercolour…) while keeping its buildings.

It uses only free services:

| Service | Used for |
|---|---|
| **Mapillary** | Street-level 360° photos (CC BY-SA) |
| **OpenFreeMap** / OpenStreetMap | The map |
| **Open-Meteo** | Historical weather (CC BY 4.0) |
| **Nominatim** (OpenStreetMap) | Place search |
| Open AI models from **Hugging Face** | Depth maps, sky and rider detection, looks |

## The screen

The panorama fills the window. Everything else floats over it:

| Where | What |
|---|---|
| Top left | The top bar (**Looks**, **Tour**, **Export**, ⚙ settings), then a card with the capture date, weather and the other years photographed here. **Details** opens the rest. |
| Top right | A small map. Its corner button (or `M`) makes it bigger. |
| Bottom left | A spinner while something loads or computes. Click it to see every task and cancel looks or tours. |
| Bottom centre | The compare bar, only while you compare two years. |
| Bottom right | Credits: photographer, licence and map. Always visible. |

To keep the screen calm:
- **One card at a time:** Looks, Tour and ⚙ open in the top-left column, and the capture card steps aside while one is open.
- **Less-used settings are folded away:** under **Options** in Looks, and **Walking options** and **Keyboard shortcuts** in ⚙.
- **A clear bottom:** nothing sits at the bottom of the screen except the credits (and the spinner while something loads), until you compare two years.
- **Nothing overlaps:** the column always stops above the compare bar and the spinner, and scrolls if a card is taller than the space.

## Features

### Map and looking around

| Feature | What it does |
|---|---|
| Coverage | Green lines show where 360° photos exist. Click one to open the nearest panorama. |
| View cone | Shows on the map which way you're looking. |
| Multi-year spots | Violet and pink dots mark places photographed in several years. |
| Look around | Drag, scroll (or `+` `−`) to zoom, or use the arrow keys. |
| Arrows on the ground | Point to the next photos along the street, and to other captures at crossings ("nearby capture" when you hover). |
| True orientation | Every panorama is levelled and pointed north using the position and rotation Mapillary worked out for it. |
| Shareable address | The page address remembers the spot and view, so reloading or sharing a link opens the same place. |

### Walking

| Feature | What it does |
|---|---|
| Walk | Click an arrow on the ground (one step), or hold ↑ to keep walking through panorama after panorama. Letting go slows you down smoothly onto the nearest panorama. |
| Pace | A person's walking pace (about 1.6 m/s) by default. **Shift + ↑** glides fast; **⚙ → Speed** picks Walk, Brisk or Glide. |
| Smooth path | The camera moves the real distance between photos along a gentle curve, so there's no sharp corner at each panorama. |
| Turn with the street | Where the street bends, your view turns with it, unless you're looking to the side. Can be switched off. |
| Motion blur | A light blur while moving, sharp again when you stop. Can be switched off. |
| Hide camera rig | The rider, bike or car carrying the camera is blurred away below you. While you walk, the other panorama's view of the street is shown in its place. Can be switched off. |
| Same capture run | Walking stays on the same capture run, so light and season don't change with every step. At a crossing it prefers a photo from the same or a nearby day. |
| Smooth light | When a step does cross to another capture, the new photo starts in the colours of the one you're leaving and eases into its own over about two seconds. |
| Walking effect | **⚙ → Walking** picks one of the three below. |

| Walking effect | How it looks | Needs |
|---|---|---|
| **Depth warp** (default) | Real parallax: near poles slide past faster than far buildings. | A depth map for both panoramas (otherwise that step uses the proxy warp) |
| **Proxy warp** | Imitates depth with a flat ground and a stand-in wall. | Nothing |
| **Crossfade** | A simple dissolve. | Nothing |

### Time travel

| Feature | What it does |
|---|---|
| Years | The capture card lists every year this spot was photographed (the current one in amber). Click one to jump there, still facing the same way. |
| Compare | The **Compare** button in the card opens a bar at the bottom that shows two years at once: **Blend** with a slider, or **Wipe** with a draggable dividing line. Click another year in the card to compare with it (it turns violet); × or Esc closes the bar. |
| Alignment | The two years are lined up automatically, and re-projected through depth when that helps. Nudge by hand with `,` and `.`. |
| One capture only | If a spot has a single year, the card shows no year row; violet dots on the map show spots with more. |

### Weather and sun

| Feature | What it does |
|---|---|
| Capture card | The weather, temperature, cloud, rain and wind when the photo was taken, plus local time, sunrise, sunset and where the sun was. |
| Sun ring | A yellow ring marks the sun in the panorama (dashed if it had set). Switch it off with **Details → Show the sun in the view**. |
| Time check | Some cameras record the time wrongly. The app checks it against the sun visible in the photo and corrects it when it can. Choose by hand under **Details → Capture time**. |
| Photo details | **Details** also lists the photographer, recording time, heading, size, whether depth is ready, and a link to the photo on Mapillary. |
| Depth view | `V` (or **⚙ → Depth view**) colours the panorama by distance: red near, blue far, dark sky. |

### Looks (AI styles)

Open with the wand button or `L`. Pick a weather preset and the street changes **at once**: the sky, colours, snow, rain and fog appear straight away, with no waiting. The AI version of the look is made in the background (about 30 s at **Quick** quality, about two minutes for painted styles) and fades in over it. You can keep looking around meanwhile.

| Kind | Presets | What changes |
|---|---|---|
| Light | Sunlight | Light only: lit walls warmer and brighter, others in shade |
| Weather | Snow, Rainy night, Autumn | The ground, roofs and sky a lot, the walls only a little; outlines stay put |
| Styles | Watercolour, Ukiyo-e, Pixel art, Oil painting | Repainted as a real painting or print (strokes, washes, flat colour), keeping the layout. Made at the larger size, and the photo's own detail is not put back on top. |
| Moody | Film noir, Cyberpunk night | Repainted as a photograph with a strong mood |
| Your own | Any description you type | Like a style |

The card shows the presets, a box to type your own description, and a status line with the next action (**Make it here**, **Cancel**, or **Make the weather version** for an older look). Everything else is under **Options**:

| Control | What it does |
|---|---|
| **Strength** | Blends from the photo (0%) to the look (100%). |
| **Photo detail** | Keeps the photo's own windows, signs and textures under the look's colours. At 0% you see the look exactly as the AI made it. Painted styles ignore it (the painting is the point). |
| **Weather effects** | The instant weather: an overcast or night sky, cooler or warmer colours, snow lying on the ground, fog that thickens with real distance, snow or rain falling in 3D (hidden behind buildings), wet ground with reflecting puddles. They come with Sunlight, Snow, Rainy night, Autumn, Film noir and Cyberpunk night, and with descriptions that mention snow, rain, fog, puddles or night. Without a depth map you still get haze and a darker ground. |
| **Light** | As photographed, the **sun at capture time**, or a sun you choose (direction and height). |
| **Quality** | Quick (about 30 s, lower resolution, the default) or High quality (about two minutes). Painted styles pick High quality by themselves. |

**Photo / Look** at the top of the card (or `B`) fades between the original and the look.

Looks are saved, so coming back to a spot shows its look at once, even with the backend off.

### Tours

Open with the route button or `T`.

| Feature | What it does |
|---|---|
| Find a place | Searches OpenStreetMap (press Enter) and flies the map there. |
| Route | Opens a saved route; it is drawn on the map with its stop count and length. **Clear** removes it. |
| Record my walk | Adds every panorama you walk to (up to 25). |
| Follow street | Builds a route along the street in the direction you're facing. |
| Look | Picks one of the looks made for this route, with its consistency and warp error. |
| Make … for all stops | Makes the Looks card's current look for every stop, in order. Finished stops turn amber on the map, and you can walk them while the rest are made. |
| Prev / Play / Next | Walks the route for you. |
| Demo route | **Helsinki Market Square** (20 stops) ships with the app, with its looks. |

The look, consistency and playback controls appear once a route is open.

| Consistency | What it does |
|---|---|
| *Smooth* (default) | Starts each stop from the previous stop's look, moved to the new viewpoint, so stops flicker much less. |
| *Smooth + colour lock* | The same, and also matches colours to the first stop. |
| *Independent* | Makes each stop on its own. |

### Saving and credits

| Feature | What it does |
|---|---|
| Export | Saves the current panorama and its details (including the photographer) to `data/panos/`. |
| Local imagery | **⚙ → Imagery → Local** browses saved panoramas without internet. |
| Credits | The photographer and licence of every panorama on screen, and the map credits, are always shown. |

## Keys

| Key | Action |
|---|---|
| ↑ / `W` | Walk forwards (hold to keep walking) |
| ↓ / `S` | Walk backwards |
| Shift + ↑ | Glide fast |
| ← → / `A` `D` | Turn |
| `+` `−` | Zoom |
| `[` `]` | Previous / next year |
| `,` `.` | Nudge the year alignment in Compare |
| `M` | Bigger / smaller map |
| `V` | Depth view |
| `L` | Looks |
| `T` | Tour |
| `B` | Photo / Look |
| Esc | Close the ⚙ menu, the task list, or Compare |

## Settings (⚙)

| Setting | Where | Choices | Default |
|---|---|---|---|
| Imagery | ⚙ | Mapillary, Local | Mapillary |
| Walking | ⚙ | Depth warp, Proxy warp, Crossfade | Depth warp |
| Speed | ⚙ | Walk 1.6 m/s, Brisk 3 m/s, Glide 6.5 m/s | Walk |
| Depth view | ⚙ | On / off | Off |
| Turn with the street | ⚙ → Walking options | On / off | On |
| Motion blur | ⚙ → Walking options | On / off | On |
| Hide camera rig | ⚙ → Walking options | On / off | On |
| Smooth light between captures | ⚙ → Walking options | On / off | On |
| Show the sun in the view | Capture card → Details | On / off | On |
| Capture time | Capture card → Details | As recorded, or recorded as local time | Picked by the sun check, else as recorded |

The menu also shows whether the backend is online (and, when it's offline, what still works). All choices are remembered after a reload.

**First start without a Mapillary token:** the app shows the setup steps instead of a panorama.

## How it works

### Two parts

| Part | What it does | Without it |
|---|---|---|
| **Frontend** (the web page) | The map, the viewer, walking, time travel, weather and sun | — |
| **Backend** (Python on your Mac) | AI models on the GPU: depth maps, rider masks, looks, tours | The app still works: stored depth and looks still show, other panoramas use the proxy warp, and new looks can't be made |

### Loading imagery

1. The app first asks Mapillary for just the chosen panorama, so it appears quickly.
2. In the background it loads the panoramas within about 30 m; these become your walking arrows.
3. As you near the edge of that area, it loads the next area ahead.
4. A lower-resolution image shows first; the full-resolution one is added a slice at a time so the screen never freezes.

### Depth maps

A depth map records how far away each point in the panorama is. The backend makes one in about 3–4 seconds:

1. Cuts the panorama into 10 ordinary photos facing different ways.
2. Runs an AI depth model (**Depth Anything V2**) on each.
3. Stitches the results back into one seamless panorama-shaped map.
4. Finds the sky with a second model (**SegFormer**) and marks it as very far.
5. Sets the overall scale by assuming the camera was 2.2 m above the ground.
6. Finds the **camera rig** (the rider, bike or car under the camera) with SegFormer, looking straight down, and saves it as a mask. Only what touches the spot directly below the camera counts, so pedestrians aren't masked.

Both are saved next to the panorama, so they are only ever made once.

### Smooth walking

| Technique | What it does |
|---|---|
| 3D shells | Each panorama is drawn as a 3D shell, pushed out by its depth map and placed where it was taken. The camera moves between the two shells while they fade across. |
| Best view per pixel | For every pixel, the app prefers the panorama that saw that spot from nearest to where the camera is now, and hides a surface clearly behind the other shell's. |
| Matching depth | If the two depth maps disagree on distances, one is scaled to match the other for that step. |
| Rider removed | The rider in each photo gets almost no weight, so the other panorama's view of the street shows there. Otherwise the next photo's rider would appear painted on the street ahead of you. |
| Steady camera | The camera follows a smooth curve at a steady pace, with no bobbing. Each panorama is seen from exactly where it was taken when you stop. |
| Ready early | While you walk to one panorama, the next is already downloaded, decoded and given its depth map. |
| Depth ahead | When you stop, depth maps are made for a few panoramas along the street in both directions. |
| GPU sharing | The backend only computes once you've stood still for over a second, because it shares the graphics chip with the browser. |

### Looks

| Part | How |
|---|---|
| The AI | **Stable Diffusion 1.5** repaints the photo from a prompt; **ControlNet Depth** keeps walls, roofs and the street in place. |
| Weather looks | From the depth map the app finds surfaces facing up (ground, roofs, ledges) and the sky, and changes those a lot and the walls only a little. **ControlNet Canny** holds the photo's outlines. |
| Over the photo | The viewer keeps the photo underneath: the look's broad colours and light, the photo's fine detail (not for painted styles). Fog, wet ground and falling snow or rain are drawn live in 3D, not saved in the image. |
| Instant weather | Before the AI look exists, the viewer grades the photo itself: colours, a replaced sky, snow on the ground, fog and puddles, using the depth map. The AI look fades in over it and the grade fades out underneath, so nothing jumps. The same grade on every photo means the weather is consistent from place to place. |
| Painted styles | Repainted harder than before (the AI is allowed to change most of the picture) with prompts that ask for brush strokes, washes or flat colour and tell it to avoid looking like a photograph. The cost is that small details like windows and people get simplified. |
| Smooth on slow machines | If frames take too long, the viewer lowers its resolution a little and raises it again once things are quick. |
| Ready sooner | The backend loads the style model when it starts, so the first look doesn't wait for it. |
| No seam | The panorama is treated as a loop, so its left and right edges join without a seam. |
| Sun | Surfaces facing the chosen sun are brightened and warmed before the AI repaints, which it turns into believable light. |
| Saved once | Each look is saved with everything that made it (preset, prompt, sun, seed), so the same request is never made twice. |

### Tours

- A route is a list of panoramas, saved in `data/routes/`.
- The backend makes the stops one after another. Each stop starts from the previous stop's look, moved into the new viewpoint using both depth maps; the AI repaints gently where both see the same thing and freely where something new appears.
- **Warp error** measures how different two neighbouring stops look where they show the same thing (lower is steadier):

| First 6 demo stops, Snow | Warp error |
|---|---|
| Independent | 18.3 |
| Smooth | 14.3 |
| Smooth + colour lock | 14.8 |

### Weather and sun

- The weather comes from **Open-Meteo**'s historical records for that place and hour, and is saved in the browser.
- The sun's position is calculated from the date, time and place; no internet is needed.
- **Checking the time:** some cameras save local time as if it were world time. There are only two possible readings, so the app looks where each puts the sun. If the photo shows a bright sun at one and not the other, it picks that one; if the sky is overcast, it keeps the recorded time and says it couldn't check.

### Lining up different years

- Photos from different years are taken from slightly different places and angles.
- The app compares edge shapes (window rows, rooflines) and turns one image until they match best.
- With depth, it also re-projects the older photo as if taken from where you stand, trying several depth scales and keeping the best (or none, if it doesn't help).

## What's saved, and where

| What | Where | Kept |
|---|---|---|
| Depth maps and rider masks | `data/panos/<id>/` | Until the depth model changes |
| Exported panoramas | `data/panos/<id>/` | Permanently |
| Looks | `data/panos/<id>/looks/` | Until the style model changes |
| Routes and each stop's look | `data/routes/<id>.json` | Permanently (the demo route is part of the project) |
| Weather for each place and day | Browser storage | Until the browser clears it |
| Capture-time choices | Browser storage (and `meta.json` on Export) | Permanently |
| Look settings, walking settings, chosen look, place searches | Browser storage | Until the browser clears it |
| AI models (about 3.5 GB) | Hugging Face cache in your home folder | Downloaded once |
| Nearby panoramas, decoded depth maps, year alignments | Browser memory | Until you close the tab |
| Panorama images | Fetched from Mapillary each time | Not saved |

## Test checklist

Tick these off when testing by hand. Start the backend and the frontend first (see [README.md](README.md)), then open http://localhost:5173.

**Layout**
- [ ] The panorama fills the window; the small map sits in the top-right corner, and its corner button (or `M`) resizes it.
- [ ] **Details** opens the weather and photo information; **Less** hides it.
- [ ] Only one card is open at a time: opening Looks, Tour or ⚙ hides the capture card, and closing it brings the card back.
- [ ] ⚙ shows Imagery, Walking, Speed, Depth view and the backend status; **Walking options** and **Keyboard shortcuts** unfold.
- [ ] The bottom of the screen shows only the credits until **Compare** is on; × or Esc hides the compare bar again.
- [ ] At 390 × 800 with Compare on, Looks → **Options** open, the column stops above the compare bar and scrolls; nothing overlaps.
- [ ] The ⚙ menu opens as a card under the top bar and closes on Esc, the ⚙ button or a click outside.
- [ ] The top bar fits on one line, also at phone width.
- [ ] The spinner appears while something loads, lists every task when clicked, and **Cancel** removes one.
- [ ] The cards keep the same dark colour whatever the panorama behind them shows.

**Map and viewer**
- [ ] Clicking a green line loads the nearest panorama; the cone turns as you look around.
- [ ] Drag, scroll-zoom and the arrow keys work; the horizon is level and north is correct.
- [ ] Reloading reopens the same spot and view.
- [ ] Photographer, licence and map credits are visible.

**Walking**
- [ ] Clicking a ground arrow walks one step; holding ↑ walks without stopping and slows smoothly on release.
- [ ] **Shift + ↑** glides fast; **⚙ → Speed** changes the pace and survives a reload.
- [ ] The camera is steady (no bob or sway); round a gentle bend the view turns with the street, and **Turn with the street** off stops that.
- [ ] **Motion blur** blurs the edges while moving, sharp when stopped.
- [ ] Looking down and ahead while walking, the rider, helmet and handlebars of the next panorama never appear on the street ahead; the street shows instead. With **Hide camera rig** off, they can.
- [ ] Holding ↑ stays in one capture year.
- [ ] Stepping onto another capture eases into its colours; with **Smooth light between captures** off, it switches straight away.
- [ ] **Depth warp:** near poles slide past faster than buildings. **Proxy warp** and **Crossfade** can be picked and survive a reload.

**Depth**
- [ ] The ⚙ menu says the backend is online, and **Details → Photo** says the depth is ready.
- [ ] `V` shows the depth view with no seam behind you.
- [ ] A new street off the demo route shows depth being computed, then ready.
- [ ] With the backend stopped, the menu says offline and walking still works.

**Time travel**
- [ ] The capture card lists several years at Market Square; clicking one keeps your view direction.
- [ ] **Compare** blends two years; **Wipe** splits them; `,` and `.` nudge the alignment.
- [ ] Both photographers are credited while comparing.

**Weather and sun**
- [ ] The capture card shows the weather, local time and sun.
- [ ] Turning towards the sun shows the yellow ring on the visible sun (try 2019, 2024, 2025 at Market Square).
- [ ] After a couple of seconds still, the card says whether the time was checked or corrected (2019 and 2023 are corrected by −3 h).
- [ ] Changing **Details → Capture time** moves the ring and is remembered; **Show the sun in the view** off hides it.
- [ ] With Open-Meteo blocked, the card says weather is unavailable but the sun still works.

**Looks**
- [ ] `L` opens Looks; **Snow** starts and the spinner shows the steps and time left.
- [ ] The snow grows in, ground and roofs first; buildings, windows and signs stay real; no seam behind you.
- [ ] Snow falls in front of buildings and drifts as you walk; far buildings fade into fog.
- [ ] Under **Options**, **Strength**, **Photo detail** and **Weather effects** work as described above.
- [ ] **Rainy night** shows rain and wet ground with reflecting puddles.
- [ ] `B` fades between photo and look; **Light → Choose the sun** lights opposite walls for opposite suns.
- [ ] Your own description (e.g. "a street on Mars") works.
- [ ] A styled spot shows its look at once on return, even with the backend stopped.

**Tours**
- [ ] `T` opens Tour; **Find a place** ("Senate Square, Helsinki") flies the map there.
- [ ] With no route, the card shows only search, Route, **Record my walk** and **Follow street**.
- [ ] **Route → Helsinki Market Square (demo)** draws the route; stops with a look are amber; the Look and Prev/Play/Next controls appear.
- [ ] **Next**, **Prev** and **Play** walk the route with each stop's look.
- [ ] **Follow street** and **Record my walk** build routes.
- [ ] **Make … for all stops** turns stops amber as they finish; **Cancel** stops it.
- [ ] *Smooth* shows a lower warp error than *Independent*.

**Saving**
- [ ] **Export** saves the current panorama; **⚙ → Imagery → Local** shows and opens it.

## Limits today

| Area | Limit |
|---|---|
| Depth | The scale is estimated from a 2.2 m camera height, not measured. Where the map is rough (thin poles, the sky's edge), fog and puddles can be a little off. |
| Rider mask | Comes from an AI model, so a bag or a bit of arm can be missed. Panoramas whose depth was made elsewhere have no mask, and only a fixed area straight down is faded. When neither photo saw the street there (just under the path), a little of the rider can still show. |
| Weather | Historical weather covers a ~25 km area, so it can disagree with the photo. The time check needs a visible sun. |
| Compare | Things in only one year (cars, people) show as ghosts. |
| Loading | Walking can pause briefly if Mapillary is slow. |
| Looks | About a minute per panorama on an M3 Pro; a 20-stop tour takes about 20 minutes. Small things (signs, cars) can change between stops. Looks made before 29 November repaint the whole picture; the card offers **Make the weather version**. |
| Tours | Use each panorama's own depth map; there's no combined 3D model of the street yet. |

**Coming next:** highlighting what changed between years. See [PLAN.md](PLAN.md) for the full roadmap.
