# How Chronos View works

A plain-language tour of what the app does and how. For setup see [README.md](README.md); for status see [HANDOFF.md](HANDOFF.md).

## The idea

Chronos View lets you walk down real streets in 360°, and go back in time to see how the same spot looked in earlier years. You can also see the real weather and sun at the moment each photo was taken, and reimagine a street with AI (snow, a rainy night, a watercolour…) while keeping its buildings. It uses only free services: street imagery from **Mapillary**, maps from **OpenFreeMap**, historical weather from **Open-Meteo** and place search from **OpenStreetMap**.

The panorama fills the screen. Around it:
- **Top left:** the top bar (Looks, Tour, Export and a ⚙ settings menu) and a card showing when the photo was taken and the weather. **Details** opens everything else. The Looks and Tour cards open in the same column.
- **Top right:** a small map. Click its corner button (or press `M`) to make it bigger.
- **Bottom:** the years bar in the middle, a small spinner on the left whenever something is loading or being computed (click it to see every running and queued task, and cancel looks or tours), and the credits on the right.

## Features

### Map
- Green lines show where 360° imagery exists. Click one to load the nearest panorama.
- A cone shows where you're looking.
- Violet and pink dots mark spots photographed in several different years.

### Looking around
- Drag to look around, scroll to zoom, or use the arrow keys.
- Every panorama is levelled and pointed north correctly using the camera position and rotation Mapillary worked out for it.
- The page address remembers where you are, so reloading or sharing a link opens the same spot and view.

### Walking
- Click the arrows on the ground, or hold ↑ to walk down the street.
- Holding ↑ walks at a person's pace (about 1.6 m/s) through panorama after panorama without stopping, and slows down smoothly when you let go. A single tap or click moves one panorama. Hold **Shift + ↑** to glide fast instead, or pick **⚙ → Speed** (Walk, Brisk, Glide).
- The camera moves the real distance between the two photos, along a gentle curve instead of straight lines, so there's no sharp corner at each panorama. Where the street bends, your view turns with it (unless you're looking to the side).
- **Body motion** (⚙): a slight head bob with each footstep, a little sway, and a small tilt. **Motion blur** (⚙): a light blur away from where you're heading. Both can be switched off.
- **Hide camera rig** (⚙): the car or bike under the camera is blurred away, and while you walk the next panorama fills in the ground there.
- Walking stays on the same capture run, so the light and season don't change with every step. At a crossing it prefers a photo from the same day, or at least a nearby date, even if it is a few metres further away.
- When a step does cross to another capture, the new panorama starts out in the colours and brightness of the one you're leaving, then eases into its own over about two seconds. After that you see the real photo. Sunshine versus cloud can't be hidden this way; it only softens the change. Turn it off with **⚙ → Smooth light between captures**.
- **⚙ → Walking** picks the effect:
  - **Depth warp** (default): uses a depth map, so near poles slide past faster than distant buildings, as in real life.
  - **Proxy warp**: imitates depth with a flat ground and a stand-in wall. It needs no depth map.
  - **Crossfade**: a simple dissolve.

### Time travel
- The **Years here** bar lists every year this spot was photographed. Click a year to jump there; you keep facing the same way.
- **Compare** shows two years at once, either blended with a slider or split by a draggable **wipe**.
- The two years are lined up automatically. You can nudge the alignment by hand with `,` and `.`.

### Weather and sun
- The card at the top left shows what it was really like when the photo was taken: the weather, temperature, cloud, rain and wind, the local time, sunrise and sunset, and where the sun was.
- A yellow ring marks the sun in the panorama (dashed if it had set). It can be switched off.
- Some cameras record the time wrongly. The app checks the time against the sun visible in the photo and corrects it when it can. You can also choose by hand under **Details → Capture time**.

### Depth view
- Press **V** (or **⚙ → Depth view**) to colour the panorama by distance: red is near, blue is far, and the sky is dark.

### Looks (AI styles)
- The wand button (or `L`) opens **Looks**. Pick a preset (Sunlight, Snow, Rainy night, Autumn, Watercolour, Ukiyo-e, Pixel art, Film noir, Oil painting, Cyberpunk night) or type your own description.
- **Weather looks** (Snow, Rainy night, Autumn) change the street, not replace it: the AI changes the ground, roofs and sky a lot and the walls only a little, and it keeps the photo's outlines. Styles (Watercolour, Pixel art…) and your own descriptions still repaint the whole picture.
- It takes about a minute (or 30 s at **Quick** quality); the spinner at the bottom left shows the steps and the time left, and you can keep looking around. A new look grows in over two seconds, starting on the ground and roofs.
- The look is shown **over the photo**:
  - **Strength** blends between the photo (0%) and the look (100%).
  - **Photo detail** keeps the photo's own windows, signs and textures under the look's colours and light. At 0% you see the look exactly as the AI made it.
  - **Weather effects**: fog that gets thicker with real distance, falling snow or rain that drifts past as you walk (and disappears behind buildings), and wet ground with puddles that reflect the street. They come with Snow, Rainy night, Autumn, Film noir and Cyberpunk night, and with your own descriptions that mention snow, rain, fog or puddles.
- **Light** can stay as photographed, use the **sun at capture time** (from the weather card), or a sun you choose. Lit walls get warmer and brighter, the others fall into shade.
- **Photo / Look** (or `B`) fades between the original and the look.
- Looks are saved, so coming back to a spot shows its look at once, even with the backend off.

### Tours
- The route button (or `T`) opens **Tour**.
- **Find a place** searches OpenStreetMap and flies the map there.
- Make a route by **Record my walk** (every panorama you walk to is added, up to 25) or **Follow street** (it steps along the street in the direction you're facing). The route shows on the map.
- **Make … for all stops** creates the current look for every stop, in walking order. You can start walking straight away: finished stops show their look, the rest show the photo. On the map, the stops turn amber as they finish.
- **Consistency:** *Smooth* (the default) starts each stop from the previous stop's look, moved to the new viewpoint using depth, and only repaints gently where both can see, freely where something new appears. This clearly reduces flicker as you walk. *Smooth + colour lock* also matches the colours to the first stop. *Independent* makes each stop on its own.
- **Prev / Play / Next** walk the route for you.
- The **Helsinki demo route** (20 stops) ships with the app; its looks load straight from disk.

### Saving panoramas
- **Export** saves the current panorama and its details (including who took it) to the `data/panos/` folder.
- Switching **⚙ → Imagery** to **Local** lets you browse saved panoramas without internet.

### Credits
- The photographer and licence of every panorama on screen are always shown, along with the map credits.

## How it works

### Two parts
- **Frontend** (the web page): shows the map and the viewer, and handles walking and time travel. It works on its own.
- **Backend** (a Python server on your machine): runs AI models on the Mac's GPU, for depth maps, looks and tours. If it isn't running, the app still works: stored depth maps and looks still show, other panoramas use the simpler walking effect, and new looks can't be made. The ⚙ menu shows whether the backend is online.

### Loading imagery
- When you pick a spot, the app first asks Mapillary for just that panorama, so it appears quickly.
- In the background, it loads the panoramas within about 30 m, which become your walking arrows.
- As you walk towards the edge of that area, it starts loading the next area ahead of you, so walking doesn't pause.
- A lower-resolution version shows first; the full-resolution image is added a slice at a time so the screen never freezes.

### Depth maps
A depth map records how far away each point in the panorama is. The backend makes one like this:
1. Cuts the panorama into 10 ordinary photos, looking in different directions.
2. Runs an AI depth model (Depth Anything V2) on each photo.
3. Stitches the results back into one seamless panorama-shaped map.
4. Uses a second AI model (SegFormer) to find the sky and mark it as very far away.
5. Corrects the overall scale by assuming the camera was 2.2 m above the ground.

Each map takes about 3–4 seconds and is saved to disk next to the panorama, so it only ever has to be made once.

### Smooth walking
- **Depth warp:** each panorama is drawn as a 3D shell, pushed out by its depth map and placed where it was taken. During a step, the camera moves from one to the other while the two shells fade across.
- **Which shell to show:** for every pixel, the app prefers the panorama that saw that spot from nearest to where the camera is now, and a surface that is clearly behind the other shell's solid surface is hidden. If the two depth maps disagree on how far away things are, one is scaled to match the other for that step.
- **Path and body:** the camera follows a smooth curve through the panoramas. A gentle bob, sway and tilt follow your footsteps, and fade out when you stop, so each panorama is still seen from exactly where it was taken.
- **Moving, not jumping:** the camera speeds up to walking pace, keeps that speed through every panorama while ↑ is held, and only brakes (landing exactly on a panorama) when you let go.
- **Getting ready early:** while you move towards one panorama, the one after it is already being downloaded, decoded and given its depth map, so the next step starts the instant you arrive. The next area of the street is loaded well before you reach it.
- **Depth further ahead:** when you stop, depth maps are made for a few panoramas along the street in both directions, so your next walk uses real depth all the way.
- **No competition for the GPU:** the backend only computes new depth maps once you've stood still for over a second, because the AI model and the browser share the same graphics chip.
- **Fallback:** if a step's panoramas have no depth map yet, that step uses the proxy warp instead.

### Looks
- The AI is **Stable Diffusion 1.5** guided by **ControlNet Depth**: it repaints the photo following a prompt, while the depth map keeps walls, roofs and the street where they are.
- **Weather looks:** from the depth map the app works out which surfaces face up (ground, roofs, ledges) and where the sky is. Each part of the picture gets its own amount of change: a lot on the ground, roofs and sky, a little on the walls. A second guide (**ControlNet Canny**) holds the photo's outlines in place.
- **Over the photo:** the viewer keeps the photo underneath. It takes the look's broad colours and light, and the photo's fine detail. Fog, wet ground and falling snow or rain are drawn live in 3D using the depth map; they are not part of the saved image.
- It works on the whole panorama at once. The image is treated as a loop, so its left and right edges join without a seam behind you.
- **Sun:** from the depth map, the app works out which way every surface faces, and brightens and warms the faces turned towards the chosen sun before the AI repaints. The AI then turns that into believable light.
- A look is saved next to the panorama with everything that made it (preset, prompt, sun, seed), so the same request is never made twice.

### Tours
- A route is a list of panoramas, saved in `data/routes/`.
- The backend makes the stops one after another. For each stop after the first, it moves the previous stop's look into the new viewpoint (using both depth maps and where the photos were taken), keeps what both can see, and lets the AI repaint gently there and freely where something new appears.
- It measures the result: **warp error** is how different two neighbouring stops look where they show the same thing (lower means steadier). On the first 6 demo stops with Snow: independent 18.3, smooth 14.3, smooth + colour lock 14.8.

### Weather and sun
- The weather comes from **Open-Meteo**'s historical records for that place and hour. It is saved in the browser, so revisiting a spot doesn't ask again.
- The sun's position is worked out from the date, time and place; no internet is needed for that.
- **Checking the time:** some cameras save local time as if it were world time, which puts the sun in the wrong place. There are only two possible readings, so the app looks where each one puts the sun. If the photo has a bright sun at one spot and not the other, it picks that reading. If the sky is overcast or hazy, it leaves the time as recorded and says it couldn't check.

### Lining up different years
- Photos from different years are taken from slightly different places and angles.
- The app compares the shapes of edges (window rows, rooflines) in both images and turns one until they match best.
- When depth is available, it also re-projects the older photo as if it had been taken from where you're standing. It tests several depth scales and keeps the one that lines up best, or skips the re-projection if that doesn't help.

## What's saved, and where

| What | Where | Kept |
|---|---|---|
| Depth maps | `data/panos/<id>/` | Permanently, until the depth model changes |
| Exported panoramas | `data/panos/<id>/` | Permanently |
| Looks | `data/panos/<id>/looks/` | Permanently, until the style model changes |
| Routes and which look belongs to each stop | `data/routes/<id>.json` | Permanently (the demo route is part of the project) |
| Weather for each place and day | Browser storage | Until the browser clears it |
| Your capture-time choices | Browser storage (and `meta.json` on Export) | Permanently |
| Your chosen look and place searches | Browser storage / memory | Until the browser clears it |
| AI models (about 3.5 GB: depth, sky, Stable Diffusion, two ControlNets) | Hugging Face cache in your home folder | Downloaded once |
| Look strength, photo detail, effects, walking speed and feel | Browser storage | Until the browser clears it |
| Nearby panorama lists, decoded depth maps, year alignments | Browser memory | Until you close the tab |
| Panorama images | Fetched from Mapillary each time | Not saved by the app |

## Feature checklist

Tick these off when testing by hand. Start the backend and the frontend first (see [README.md](README.md)), then open http://localhost:5173.

**Layout**
- [ ] The panorama fills the window; the small map sits in the top-right corner.
- [ ] The map's corner button (or `M`) makes it bigger and smaller again.
- [ ] **Details** on the card opens the weather and photo information, and **Less** hides it.
- [ ] The ⚙ menu opens as a card under the top bar (pushing the photo card down, same width), and closes on Esc, the ⚙ button or a click outside.
- [ ] The top bar fits on one line (logo, Looks, Tour, Export, ⚙), also at phone width.
- [ ] A small spinner appears at the bottom left while something loads or computes (e.g. a new street), and disappears after.
- [ ] Clicking the spinner lists every task; with several looks clicked (e.g. Sunlight, Snow), the later ones say "queued", and **Cancel** removes one.
- [ ] The top bar and cards keep the same dark colour whatever the panorama behind them shows (no flicker).

**Map and viewer**
- [ ] Green coverage lines appear; clicking one loads the nearest panorama.
- [ ] The cone on the map turns as you look around.
- [ ] Drag, scroll-zoom and the arrow keys all work in the viewer.
- [ ] The horizon is level and north is correct (compare with the map).
- [ ] Reloading the page reopens the same spot and view.
- [ ] Photographer, licence and map credits are visible.

**Walking**
- [ ] Clicking a ground arrow walks one step.
- [ ] Holding ↑ walks down the street at a walking pace with no stop at each panorama, and slows down smoothly when released; a single tap moves one panorama.
- [ ] **Shift + ↑** glides fast; **⚙ → Speed** changes the pace, and the choice survives a reload.
- [ ] Walking round a gentle bend turns the view with the street; there's no sharp turn at each panorama.
- [ ] With **Body motion** on there's a slight bob and sway while walking, and none when standing still; switching it off makes walking perfectly steady.
- [ ] With **Motion blur** on, the edges blur a little while moving and are sharp again when you stop.
- [ ] Looking straight down, the car or bike under the camera is blurred away (**Hide camera rig**); unticking it shows it again.
- [ ] Holding ↑ stays in one capture year (the year chip doesn't change while you walk).
- [ ] Stepping onto another capture (a "nearby capture" arrow) starts in the current light and eases into the new photo's own colours; with **⚙ → Smooth light between captures** off, it switches straight away.
- [ ] Walking past the end of the loaded area doesn't pause for long.
- [ ] **Depth warp:** near poles slide past faster than buildings.
- [ ] **Proxy warp** and **Crossfade** can be picked from the Walk menu, and the choice survives a reload.

**Depth**
- [ ] The ⚙ menu says the backend is online, and **Details → Photo** says the depth is ready.
- [ ] **V** (or **⚙ → Depth view**) shows the depth view (red near, blue far, dark sky) with no seam behind you.
- [ ] Clicking a new street off the demo route shows the depth being computed, then ready.
- [ ] With the backend stopped, the ⚙ menu says it's offline and walking still works.

**Time travel**
- [ ] The **Years here** bar lists several years at Market Square.
- [ ] Clicking a year jumps there and keeps your view direction.
- [ ] **Compare** blends two years; **Wipe** splits them with a draggable line.
- [ ] The two years line up; `,` and `.` nudge the alignment.
- [ ] Both photographers are credited while comparing.

**Weather and sun**
- [ ] The card at the top left shows the weather, local time and sun for the current photo.
- [ ] Turning towards the sun's direction shows the yellow ring on the visible sun (try 2019, 2024, 2025 at Market Square).
- [ ] After standing still for a couple of seconds, the panel says whether the capture time was checked or corrected (2019 and 2023 are corrected by −3 h).
- [ ] Changing **Details → Capture time** by hand moves the sun ring, and the choice is remembered after a reload.
- [ ] Unticking **Show the sun in the view** hides the ring, and the choice survives a reload.
- [ ] The panel updates as you walk, and walking stays smooth.
- [ ] With the internet blocked for Open-Meteo, the panel says weather is unavailable but the sun still works.

**Looks**
- [ ] The wand (or `L`) opens Looks; clicking **Snow** starts it, and the spinner shows "Styling: Snow · step N/15 · ~N s".
- [ ] When done, the snow grows in over two seconds, ground and roofs first; the buildings, windows and signs are the real ones; turning right round shows no seam.
- [ ] Snow falls in front of the buildings and drifts past as you look around and walk; far buildings fade into the fog.
- [ ] **Strength** at 0% shows the photo, 100% the full look; **Photo detail** at 0% shows the look exactly as made.
- [ ] Unticking **Weather effects** removes the fog, snow and wet ground but keeps the look.
- [ ] **Rainy night**: rain streaks, and wet ground with puddles reflecting the buildings.
- [ ] **Photo / Look** and `B` fade between the original and the look.
- [ ] **Light → Choose the sun**: two opposite sun directions light opposite walls.
- [ ] Your own description (e.g. "a street on Mars") works.
- [ ] Coming back to a styled spot shows the look at once; with the backend stopped it still shows, and the card says new looks need the backend.
- [ ] Walking and looking around stay smooth while a look is being made.

**Tours**
- [ ] The route button (or `T`) opens Tour; **Find a place** ("Senate Square, Helsinki") lists places, and clicking one flies the map there and loads a panorama nearby.
- [ ] **Route → Helsinki Market Square (demo)** goes to its first stop and draws the route on the map; **Look** lists the stored looks (e.g. Snow · smooth), and the stops with a look are amber.
- [ ] **Next**, **Prev** and **Play** walk the route; each stop shows its look.
- [ ] **Follow street** builds a route ahead of you; **Record my walk** adds each pano you walk to.
- [ ] **Make … for all stops** starts a tour job; stops turn amber on the map as they finish and you can walk them meanwhile; **Cancel** stops it.
- [ ] The **Look** list shows a lower warp error for *smooth* than for *independent*.

**Saving**
- [ ] **Export** saves the current panorama (with any capture-time correction).
- [ ] **⚙ → Imagery → Local** shows saved panoramas on the map and opens them.

## Limits today
- Depth scale is estimated (from the 2.2 m camera height), not measured.
- Historical weather is for a ~25 km area, so it can disagree with what the photo shows.
- The capture-time check needs a visible sun; on overcast or hazy days you choose by hand.
- Things that exist in only one year (cars, people) show as ghosts in Compare.
- Walking can briefly pause if Mapillary is slow to answer.

- Looks take about a minute per panorama on an M3 Pro; a 20-stop tour takes about 20 minutes.
- The AI can still change small things between stops (signs, cars). Weather looks keep much more of the photo than styles do.
- Looks made before 29 November repaint the whole picture. The Looks card offers **Make the weather version** for them. **Photo detail** helps the old ones too, but they don't line up exactly with the photo.
- Fog, puddles and falling snow follow the depth map, so where it is rough (thin poles, the sky's edge) they can be a little off.
- Tours use each panorama's own depth map; they don't build a combined 3D model of the street yet.

## Coming next
- Highlighting what changed between years.

See [PLAN.md](PLAN.md) for the full roadmap.
