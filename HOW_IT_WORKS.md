# How Chronos View works

A plain-language tour of what the app does and how. For setup see [README.md](README.md); for status see [HANDOFF.md](HANDOFF.md).

## The idea

Chronos View lets you walk down real streets in 360°, and go back in time to see how the same spot looked in earlier years. You can also see the real weather and sun at the moment each photo was taken. It uses only free services: street imagery from **Mapillary**, maps from **OpenFreeMap**, and historical weather from **Open-Meteo**.

The panorama fills the screen. Around it:
- **Top left:** the top bar (Export, Depth view and a ⚙ settings menu) and a card showing when the photo was taken and the weather. **Details** opens everything else.
- **Top right:** a small map. Click its corner button (or press `M`) to make it bigger.
- **Bottom:** the years bar in the middle, a small spinner on the left whenever something is loading or being computed, and the credits on the right.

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
- The camera moves the real distance between the two photos, so the step feels like walking rather than jumping.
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
- Press **V** to colour the panorama by distance: red is near, blue is far, and the sky is dark.

### Saving panoramas
- **Export** saves the current panorama and its details (including who took it) to the `data/panos/` folder.
- Switching **⚙ → Imagery** to **Local** lets you browse saved panoramas without internet.

### Credits
- The photographer and licence of every panorama on screen are always shown, along with the map credits.

## How it works

### Two parts
- **Frontend** (the web page): shows the map and the viewer, and handles walking and time travel. It works on its own.
- **Backend** (a Python server on your machine): runs AI models to compute depth maps on the Mac's GPU. If it isn't running, the app still works; it just uses the simpler walking effect for panoramas that have no depth map yet. The ⚙ menu shows whether the backend is online.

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
- **Getting ready early:** depth maps for nearby panoramas (the one straight ahead first) are fetched, decoded in the background and sent to the graphics card before you need them.
- **No competition for the GPU:** the backend only computes new depth maps once you've stood still for over a second, because the AI model and the browser share the same graphics chip.
- **Fallback:** if a step's panoramas have no depth map yet, that step uses the proxy warp instead.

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
| Weather for each place and day | Browser storage | Until the browser clears it |
| Your capture-time choices | Browser storage (and `meta.json` on Export) | Permanently |
| AI models (about 500 MB) | Hugging Face cache in your home folder | Downloaded once |
| Nearby panorama lists, decoded depth maps, year alignments | Browser memory | Until you close the tab |
| Panorama images | Fetched from Mapillary each time | Not saved by the app |

## Feature checklist

Tick these off when testing by hand. Start the backend and the frontend first (see [README.md](README.md)), then open http://localhost:5173.

**Layout**
- [ ] The panorama fills the window; the small map sits in the top-right corner.
- [ ] The map's corner button (or `M`) makes it bigger and smaller again.
- [ ] **Details** on the card opens the weather and photo information, and **Less** hides it.
- [ ] The ⚙ menu opens as a card under the top bar (pushing the photo card down, same width), and closes on Esc, the ⚙ button or a click outside.
- [ ] A small spinner appears at the bottom left while something loads or computes (e.g. a new street), and disappears after.

**Map and viewer**
- [ ] Green coverage lines appear; clicking one loads the nearest panorama.
- [ ] The cone on the map turns as you look around.
- [ ] Drag, scroll-zoom and the arrow keys all work in the viewer.
- [ ] The horizon is level and north is correct (compare with the map).
- [ ] Reloading the page reopens the same spot and view.
- [ ] Photographer, licence and map credits are visible.

**Walking**
- [ ] Clicking a ground arrow walks one step.
- [ ] Holding ↑ walks smoothly down the street without stutter.
- [ ] Walking past the end of the loaded area doesn't pause for long.
- [ ] **Depth warp:** near poles slide past faster than buildings.
- [ ] **Proxy warp** and **Crossfade** can be picked from the Walk menu, and the choice survives a reload.

**Depth**
- [ ] The ⚙ menu says the backend is online, and **Details → Photo** says the depth is ready.
- [ ] **V** shows the depth view (red near, blue far, dark sky) with no seam behind you.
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

**Saving**
- [ ] **Export** saves the current panorama (with any capture-time correction).
- [ ] **⚙ → Imagery → Local** shows saved panoramas on the map and opens them.

## Limits today
- Depth scale is estimated (from the 2.2 m camera height), not measured.
- Historical weather is for a ~25 km area, so it can disagree with what the photo shows.
- The capture-time check needs a visible sun; on overcast or hazy days you choose by hand.
- Things that exist in only one year (cars, people) show as ghosts in Compare.
- Walking can briefly pause if Mapillary is slow to answer.

## Coming next
- AI relighting and artistic styles (using the sun direction from the weather panel).

See [PLAN.md](PLAN.md) for the full roadmap.
