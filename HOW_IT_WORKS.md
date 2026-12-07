# How #VibeWalk works

A plain-language guide to what the app does and how. Setup is in [README.md](README.md); status and test steps are in [HANDOFF.md](HANDOFF.md).

## The idea

Walk down real streets in 360°, go back in time to see the same spot in earlier years, see the real weather and sun at the moment each photo was taken, and reimagine the street with AI (snow, a rainy night, a cyberpunk city, a watercolour, or anything you describe) while keeping its buildings, with neighbouring spots matching as you walk. Only free services are used:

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
| Before the app | A landing page at `/landing/` introduces #VibeWalk with shots from the app and links into it. |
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
| Feel | A smooth path with no corner at each panorama, the view turning with the street, light motion blur while moving, and the person who took the photos removed: look down and you see the street under them, not their bike. All can be switched off in ⚙. |
| Same capture run | Walking stays on one capture run; when a step does cross to another, the new photo starts in the old one's colours and eases into its own. |
| Walking effect | **⚙ → Walking** (or **J** to switch): **Depth warp** (default, real parallax; needs depth for both panoramas, else that step uses a simpler stand-in of flat ground and a wall) or **Original (jump)**, Mapillary's own cut: you're at the next panorama at once while the two photos dissolve in about a quarter of a second, with no motion. These are the two we compare. |

### Time travel

| Feature | What it does |
|---|---|
| Years | The capture card lists every year photographed here; click one to jump there, still facing the same way (`[` `]`). |
| Compare | Shows two years at once: **Blend** with a slider or **Wipe** with a dividing line. Lined up automatically, re-projected through depth when that helps; nudge with `,` `.`. |

### Weather and sun

| Feature | What it does |
|---|---|
| Capture card | Weather, temperature, cloud, rain and wind when the photo was taken; local time, sunrise and sunset. |
| Time check | Some cameras record local time as world time. The app checks which reading puts the sun where the photo shows it and uses that one. |
| Depth view | `V` colours the panorama by distance: red near, blue far, dark sky. |

### Looks (AI styles)

Open with the wand or `L`. A look takes about **10 seconds**; it grows in over two seconds, ground and roofs first.

| Preset | What you see |
|---|---|
| **Sunlight**, **Autumn**, **Film noir** | A clear sunny day; autumn colours and fallen leaves; a black-and-white 1940s night with glowing lamps. |
| **Watercolour**, **Oil painting**, **Ukiyo-e**, **Pixel art** | The street repainted as a painting, a woodblock print or a video game, keeping its layout. The photo's own detail is never laid over these, and they get no fog or falling snow. |
| **Snow** | An overcast winter day: grey sky, soft light, thick snow on the ground, roofs, cars and ledges, tyre tracks and footprints. |
| **Rainy night** | Street lamps and lit windows, wet cobbles reflecting the lights, umbrellas. |
| **Cyberpunk night** | Neon signs and shop boards on the buildings, billboards, cables overhead, steam and a smoggy sky. |

**Your own look:** type a description under the presets ("a foggy autumn morning", "the square at midnight in a snowstorm") and press Enter or **Make**. The AI is told to keep the street as it is and change only what you describe. Snow or rain in your words adds falling snow or rain, and night adds a glow on lights; fog and wet streets come from the AI's picture itself. Your own looks count towards the same daily limit, and tours use the presets only.

The moment you pick a look, the street takes on its mood (grey winter light, or a night sky) while the real look is made; the look then fades in over it. If no look can be made (no key, the day's quota used, offline), this lighter version stays and the card says so. **Weather effects** adds fog by real distance (a haze towards the horizon where depth isn't ready yet) and 3D falling snow or rain, hidden behind buildings. Under **Options**, **Strength** blends from the photo (0%) to the look (100%, the default) and **Photo detail** lays the photo's own windows, signs and textures over the look's colours (0%, the default, shows the look as made). **Photo / Look** (`B`) switches between the original and the look. Looks are saved, so a spot shows its look at once next time, even offline.

**Walking with a look on:** neighbouring spots look like the same street.
- A spot without a look **borrows** one from the styled spots around it a moment after you arrive, with no AI call and nothing taken from the daily limit. The card says "taken from the looks nearby"; **Make it here** asks the AI for this spot's own.
- **The look follows you:** once a spot shows a look, the spots one step **ahead, behind, left and right** of where you're looking get it too, a moment later and in the background, so stepping any way keeps the look instead of dropping back to the photo. They borrow it first; if borrowing doesn't work there, the AI makes it with this spot's look as the example, but only while more than 10 looks are left today.
- At the spot the app opens at, all ten presets are already made, and the four spots around it have them too.
- A look the AI makes next to a styled spot is shown that spot's look as an example, so it matches it and shares its sky.
- While you walk, the spot ahead first shows the look you are leaving on everything both spots can see, then settles into its own over about a second, instead of the two swapping halfway.

### Tours

Open with the route button or `T`.

| Feature | What it does |
|---|---|
| Find a place | Searches OpenStreetMap (press Enter) and flies there. |
| Build a route | **Follow street** (along the street you face) or **Record my walk** (up to 25 stops). The **Helsinki Market Square** demo route ships with the app: 10 stops about 3 m apart, every panorama along that stretch of the square. |
| Look | Pick a look (**Photo** or any of the ten presets; your own descriptions are for single spots only). It's made as one look shared along the whole street, so a building looks the same from every stop. If the route already has it, it shows straight away, with how many stops are ready; if not, the card offers to make it. |
| Make … for all stops | Makes the picked combination for the whole route; finished stops turn amber on the map and can be walked while the rest are made. |
| Prev / Play / Next | Walks the route for you. |
| **Demos** | Three buttons at the top of the card play the same 20 steps on their own route: **Street** (along the market square) or **Corner** (turning off the street, across the Esplanadi and on along the next street, to see the light change across streets) on their own, at a brisk cycling pace (about 20 seconds): **Our walk** (depth warp, the rider removed, colours matched, panoramas loaded ahead), **Our walk in Snow** (the same with one shared snowy street) and **The original** (what Mapillary does: a cut from one photo to the next, the rider still there, at the same pace). A demo first loads what its stops need ("Loading the stops…"), then walks; everything it needs is stored in the project, so it plays without the backend. Click the row again (■) or press ↑/↓ to stop; your own settings come back, and the demo's look stays on screen. |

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

**The street under the rider.** The demo photos were taken by a cyclist with the camera above their head, so the bottom of every panorama is the rider and the bike. The panoramas taken a few metres ahead and behind saw that patch of ground without anyone on it. Once a panorama and its neighbours have depth maps, the backend:

1. **Lines the neighbours up.** Their recorded positions can be a metre or two off (more where there's no reconstruction). So each neighbour's view of the street around the rider is compared with this photo, and the neighbour is nudged until the cobbles and lines match. A neighbour that can't be matched isn't used.
2. **Finds the whole rider.** The AI mask sometimes misses a helmet seen from above, or a grey disc the camera painted over the ground. Whatever the photo shows near straight down that the lined-up neighbours saw as plain street is added to it.
3. Treats the rider's area as flat ground at the camera's height (measured from the ground around the rider).
4. Takes each point of that ground from the nearest neighbour that could see it (never from the neighbour's own rider), and evens out its brightness so it matches the ground around it.
5. Fills in anything no neighbour saw with **LaMa**, an open AI model that fills holes in photos with texture that continues around it (cobbles, road lines, crossings), looking straight down so the street isn't stretched.
6. **Checks the result** as you'd see it looking down. If it doesn't look like the street around it (wrong colour, sky or a car pasted in, a visible edge), it is thrown away, and the rider's area is filled by LaMa from the street around it instead. Before LaMa (12-07) that fill was a plain blur of the street's colours.

The patch is saved next to the depth map, made once (about five seconds), and laid over the photo by the viewer, so the bike lane, kerbs and crossings carry on where the bike was. New AI looks are made from the cleaned photo too. Without a patch yet, the bottom of the panorama is blurred as before. On the demo street every stop gets a patch from its neighbours. Off it, about a third do; the rest get the plain fill, mostly where the photos were taken 10 m apart.

Everything is saved next to the panorama, so it is made only once.

### Smooth walking

Each panorama is drawn as a 3D shell pushed out by its depth map and placed where it was taken; the camera moves between the two shells while they fade across. Per pixel, the app prefers the panorama that saw that spot from nearest, hides the rider so the other panorama's street shows instead, and keeps everything ready early. After every move, the panoramas you might step to next (ahead, behind, the other arrows, one more along the street) are downloaded and decoded in the background, and the ones ahead and behind are already on the graphics card, so a step starts in the very next frame. While you hold a key, the panorama after the one you're walking to is prepared first. Because the depth now agrees with Mapillary's reconstruction, things mid-step stay single instead of sliding apart into two copies: on the demo street the doubling dropped by about 80%.

Falling snow and rain stay where they are in the world as you walk. (They used to jump a few metres at each arrival, because the viewer re-centres itself on every new panorama.)

### Looks

The backend sends the panorama with a written instruction ("turn this into an overcast winter day… keep every building and sign") to **FLUX.2 [klein]** on Cloudflare (free: about 85 looks a day), and asks twice (once turned halfway round) so there is no seam behind you. For **Snow**, the backend then puts the snow onto the real photo at full resolution: every building, window and sign stays the photo's own, toned to grey winter light, and only the snow the model painted on surfaces that face up (the street, roofs, ledges) and its grey sky come from the model. The model's picture is first lined up with the photo, because it comes back slightly squashed. Objects close to the camera, like a bollard, come back a little out of place and too big, which would leave bare street around them; those gaps get the model's snow from around them, while the object itself stays the photo. The viewer shows that picture as it is and adds fog and falling snow or rain live in 3D. Each look is saved with what made it, so the same request is never made twice.

**Painted styles and your own looks.** For the painted presets the instruction asks for real brush strokes, washes or flat colour and says "not a photograph" (milder wording came back as a photo with a filter), and the viewer never lays the photo's detail over them. A description you type is wrapped in the same "keep every building and sign" instruction; the AI paints the fog or wet streets you ask for, so the viewer adds only falling snow or rain and glow.

### Walking with looks: keeping neighbours alike

Each look is made for one spot, so two spots a few metres apart could get different snow, a different sky or different brush strokes, and walking between them showed one look swapping for the other. Four things keep them alike:

| Method | What happens | Costs |
|---|---|---|
| **Borrowed looks** | A spot without a look gets one put together from the styled spots within about 30 m. Using the distance maps and where each photo was taken, every surface takes its colours from the nearby look that saw it from closest, so a wall looks the same from every spot. The ground right under the camera is taken from a neighbour too, even though the neighbour saw it from farther away (a little blurrier, but better than bare street). Where no neighbour saw a surface, the photo shows, tinted to match. For Snow, the snow on the ground stays exactly where the neighbour put it, while the buildings are still this spot's own photo. The app makes these in the background a moment after you arrive, for the spot you're on and the next ones along the street. | No AI call; about 3 seconds each |
| **A neighbour as the example** | When you press **Make it here** next to a styled spot, the AI is shown that spot's look, moved into this view, as a second picture with "match its style, colours, light, weather and sky". The result is then nudged towards that look's colours and takes its sky. | One AI look, as usual |
| **One sky per area** | A borrowed look takes the sky of the oldest look nearby, and a look made with an example takes the example's sky. The sky is the biggest and most visible part of a panorama. | Nothing extra |
| **Carrying the look across a step** | While walking from one look to another, the spot ahead is first shown in the look you're leaving, on everything the spot you're leaving could see (checked with its distance map, so hidden corners and the rider aren't copied). After you arrive, that fades into the new spot's own look over about a second. Things that only the new spot can see show its own look straight away. | Done live in the viewer; walking stays at 60 fps |

A spot's own look always wins over a borrowed one: borrowed looks fill in until the AI has made one for that spot.

**How it's measured.** For each step of the demo route, both looks are drawn from the halfway point, as the viewer shows them mid-step, and compared wherever both show the same surface. Over eight spots of the first demo route (steps of 3–6 m) the look changed per step by:

| | Snow | Watercolour |
|---|---|---|
| Each spot's own look (before) | 17.7 | 16.3 |
| With the methods above | 11.7 (a third less) | 7.6 (about half) |
| The sky alone, before → after | 7.5 → 1.5 | 6.4 → 1.4 |

Snow can't go much lower: its buildings are each spot's own photo on purpose, and the photos themselves differ by about 16 from spot to spot. Matching colours separately for sky, ground and walls was also tested and left out: what still differs is texture and where the snow lies, not colour.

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
| Depth maps (fitted and raw), rider masks, the street under the rider | `data/panos/<id>/` | Until the depth model changes |
| Mapillary reconstructions | `data/eval/sfm/` | Permanently (shared by nearby panoramas) |
| Exported panoramas | `data/panos/<id>/` | Permanently |
| Looks (also each tour stop's look, and borrowed looks with the spots they came from) | `data/panos/<id>/looks/` | Until the look model or its instructions change |
| Routes and their looks | `data/routes/<id>.json` | Permanently (the demo route is part of the project) |
| Weather, capture-time corrections, settings, searches | Browser storage (capture time also in `meta.json` on Export) | Until the browser clears it |
| AI models (~1 GB for depth) | Hugging Face cache in your home folder | Downloaded once |
| Panorama images | Fetched from Mapillary each time | Not saved |

## Limits today

| Area | Limit |
|---|---|
| Depth | Where Mapillary has no reconstruction, distances are estimated from a 2.2 m camera height and can be off. Objects right next to the camera (a lamp post beside the path) can still double a little mid-step. |
| Rider | The street put in its place comes from photos a few metres away, so it is softer than the photo. Where the neighbours can't be used, LaMa fills it from the street around: cobbles and lines carry on, but it's invented, and a car the camera sat on can be only partly covered (the car reaches beyond the area that's filled). A rider sitting off to the side that the AI mask misses completely is only partly covered, and a shadow that doesn't touch the rider stays. Painted looks made before the patch still show the rider. |
| Weather | Historical weather covers a ~25 km area, so it can disagree with the photo; the time check needs a visible sun. |
| Compare | Things present in only one year (cars, people) show as ghosts. |
| Looks | About 85 a day on the free tier. The model sees the whole panorama at low resolution, so looks are soft up close. Borrowed looks can stretch the ground right under the camera (seen from the neighbour, farther away), and are made once: a newer look nearby doesn't remake them. For Snow the buildings still differ as much as the photos do. Carrying the look across a step only happens between two looks: walking from a look onto a plain photo is a normal fade. |

**Coming next:** highlighting what changed between years. See [PLAN.md](PLAN.md).
