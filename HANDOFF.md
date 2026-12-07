# HANDOFF: current status

Living document, updated at the end of every stage (ritual in [CLAUDE.md](CLAUDE.md)). Last updated 2026-12-07 (Stage 4c built: three demos, every look at the start, looks that follow you, LaMa under the rider; 4b still waiting for review).

## Status

| Stage | Status |
|---|---|
| 0–4, 5, 6, 6b | approved (local tags `stage-0` … `stage-6b`, not pushed) |
| **5b** Hosted looks, three presets | built; **Snow is put on the actual photo** (12-01): buildings stay the photo, the model gives the snow and sky; **owner review pending** |
| **5c** Viewer effects (`test` branch ideas) | built 12-01: instant grade, fog without depth, rain ≥ 1.5 px, dynamic resolution, `?debug` overlay, headless checks; **owner review pending** |
| **5d** More looks and your own look | built 12-01: the seven cut presets and the prompt box are back on the hosted model; CLIP 7/7 at stop 8; **owner review pending** (stops 3 and 14 not made) |
| **6c** One shared street | built; walking accepted by the owner ("good for now"); shared Snow tours judged again after the Snow fix |
| **6d** Consistent looks while walking | built 12-01: borrowed looks, a neighbour as reference, the look carried across steps, one sky per area, weather that doesn't jump; look change per step −34% (Snow) / −53% (Watercolour); **owner review pending** (walk it) |
| **4b** Depth warp vs the jump | built 12-03 … 12-06: Depth warp and Original (jump) only; the rider hidden off the route too (neighbours lined up, missed riders found, bad patches replaced by a fill); nearby panos preloaded (steps start in one frame); depth-warp ideas measured, none of the cheap ones helped; **owner review pending** |
| **4c** Demos and looks that follow you | built 12-07: three one-click demos of the same 20 steps (ours, ours in Snow, the original), all ten looks at the start pano with its four neighbours, looks made for the panos around you, LaMa fills under the rider; **owner review pending** (tested together with 4b) |
| 7–9 | not started |

City: **Helsinki Market Square**; demo route `data/routes/demo.json`: **10 stops, every panorama of the sequence, 3.0–3.1 m apart (~28 m)** since 12-01 (it was 20 stops over ~101 m with half the steps 6 m; old IDs in SPIKE_RESULTS.md). Stop numbers in older results below refer to the 20-stop route. **Cached data was cleared on 11-30**; demo depth was rebuilt on 12-01 (`precompute_depth --demo-route`), but looks still have to be remade as tours. The numbers in these docs were measured before the clear. 5b and 6c were built by two Claude sessions working on `main` in the same folder (see CLAUDE.md hard rules).

## What exists

- **Map and viewer:** MapLibre (OpenFreeMap) with Mapillary coverage, multi-year dots, route line and place search; our three.js viewer levelled by SfM rotation; nav arrows; URL keeps pano and view.
- **Walking:** depth warp, or Mapillary's original jump for comparison (Stage 4b A, 12-03; **J** switches), starting in the next frame because the panos you may step to are decoded and uploaded ahead (4b D), at a walking pace along smooth curves, through panos while ↑ is held; turn with the street, motion blur, rider mask, smooth light between captures. Depth is **fitted to Mapillary's 3D reconstruction** (6c), which cut mid-step doubling by ~80%.
- **Time travel:** year chips in the capture card, Compare (blend/wipe) aligned by gradient matching and depth re-projection.
- **Weather and sun:** Open-Meteo at the capture hour, local time, per-sequence capture-time check (automatic; the menu and the sun marker were removed 12-07).
- **Looks:** ten presets (Snow, Rainy night, Cyberpunk night; Sunlight, Autumn, Film noir; painted: Watercolour, Oil painting, Ukiyo-e, Pixel art) or your own description, in ~10 s from FLUX.2 [klein] on Cloudflare Workers AI (free quota ledger); shown as finished pictures (Snow is put on the actual photo at full resolution by the backend, 12-01) with depth weather effects (glow on bright lights, gusting snow, fainter rain, fog capped at 120 m; no viewer wet ground on hosted looks). The old local SD looks stay on disk, unused.
- **Consistent looks while walking (12-01):** a pano without a look borrows one from styled neighbours within 30 m (baked through depth, no model call; made in the background ~1.5 s after arriving, for the pano and its two nearest links); **Make it here** next to a styled pano sends that pano's look as a reference and takes its sky; walking look → look, the next pano first shows the previous pano's look on surfaces it saw and settles into its own over ~1 s; falling snow and rain no longer jump at arrival. Measured on demo stops 1–8 (`walk_consistency --looks`).
- **Tours:** search, Follow street / Record my walk, one job per route; one look shared along the whole route (the per-stop choice was removed 12-07); Prev/Play/Next. Snow on the demo route measured 5.17 shared vs 12.79 independent (plain photos 9.6); those looks were cleared and are remade after the Snow fix.
- **Backend:** FastAPI, single-worker job queue: `/depth`, `/looks`, `/routes`, `/tours`, `/jobs`, `/health` (with quota). Logs in `data/eval/` (timings, tours, consistency, quota).
- **The street under the rider (12-01, 4b C 12-06):** looking down shows the street, not the photographer: each pano's `nadir.png` is made from its same-sequence neighbours' photos through depth (~5 s, no AI), after lining them up on the street around the rider and finding riders the AI mask missed; a patch that doesn't fit the street is replaced by the rider's area filled from the street around it. Shown over the photo, used for new looks and Snow re-finishes.
- **Demos (4c, 12-07):** Tour card → **Demos**: ▶ Our walk, ▶ Our walk in Snow, ▶ The original. Each walks the 20 steps of `data/routes/demo-walk.json` (the 10 demo stops and the next 11 panos of that capture run, ~3.1 m apart, ~63 m) on its own at half of glide speed (~20 s), after loading what the stops need. Depth, rider patches and the shared Snow tour for all 21 stops are stored in `data/`.
- **Looks follow you (4c D):** with a look on, the links ahead, behind, left and right of the view get it too (borrowed; made with a reference only while > 10 looks are left).
- **Tests:** 169 Vitest, 89 pytest (fake models and editor, no network).

## How to test

Start the backend and the frontend ([README.md](README.md)), open http://localhost:5173.

**6c: walking**
1. Hold ↑ from demo stop 1 for ~10 s. Facades, the far square and road markings stay single mid-step instead of sliding apart into two copies; a lamp post right beside the path may still double a little.
2. After `precompute_depth --demo-route`, `python -m backend.eval.walk_consistency` prints doubling ≈ 0.75° and pop area ≈ 29% (`--depth-file depth_raw.png` shows the old 3.9° / 86%).
3. A new street off the route: its depth job ends with "fitting depth to Mapillary's reconstruction", and **Details → Photo** says depth is ready.

**6c: shared street tours**
4. (After the Snow fix, once the demo Snow tours are remade, shared street and independent.) Tour (`T`) → Route → **Helsinki Market Square (demo)** → Look: **Snow · shared street**. Prev/Next through stops 1–6: the same buildings, trees, cars and sky keep the same snow from stop to stop; only the ground right under the camera differs a little.
5. Compare with **Snow · independent**: the market side, trees and sky change from stop to stop. The look list shows each one's warp error (lower is steadier).
6. A new route (**Follow street**, 6–8 stops): pick Look **Snow** (always shared along the route); the card says it isn't made yet → **Make Snow for all stops**: keyframes first, then every stop; finished stops turn amber, and the card then says "20/20 stops" (or N/N) with the warp error. Switching Consistency or Look shows that combination at once if it exists, else offers to make it.

**5b: looks**
7. **Snow on the photo (12-01):** demo stop 5, `L` → **Snow** (already made, no quota). Every building, window, awning, sign and car is the original photo, as sharp as with the look off. The street and pavements carry the model's snow with tyre tracks and line up with the real kerbs and crossings (no doubled stripes). The sky is a smooth grey with nothing floating above the roofs. Posts and bollards are intact. `B` switches to the original and the city is the same. Known weak spot: a car right beside the camera can get a smeared snow patch.
8. `L` → **Snow**, **Rainy night**, **Cyberpunk night** on demo stops 2, 5 and 8: each in ~10–20 s, no seam behind you, buildings and signs kept; Cyberpunk shows neon signs (not a tint) and starts at Photo detail 0%.
9. Without the Cloudflare keys the card explains that new looks need them; with the quota used up it says so (and when it resets); otherwise it shows how many looks are left today. Stored looks still show.
10. Start a tour (or depth for a new spot), then pick a look: the look still arrives in ~10 s.

**The street under the rider (12-01)**
27. Open demo stop 2 and look straight down (drag down, or `#…&pitch=-60` in the address): at first the cyclist and bike show (blurred near the bottom); within ~2 s they're replaced by the bike lane and kerb. Look the other way: same. Reload: the street is there at once (`data/panos/<id>/nadir.png`).
28. Walk the route with ↑ held, looking down a little: the panos ahead already have their patch (made in the background), so no rider appears on arrival.
29. ⚙ → untick hide the rider: the photographer comes back; tick it again: gone.
30. Make a look at a pano that has its patch: the look has no rider either (looks made before still show one).

**Consistent looks while walking (12-01)**
21. Demo stops 2, 4, 5, 7 and 9 have Snow and Watercolour looks from the 12-01 measurement (made on the old route; the looks are in `data/panos`, not tracked); stops 1, 3, 6 and 8 have none yet. `L` → **Watercolour** at stop 0 or 2, then walk the route forward (↑ held): stops without a look borrow one in the background a moment after you reach the stop before them, so the painting stays the same painting from stop to stop; the card says "taken from the looks nearby" at borrowed stops. Same with **Snow**: the same tyre tracks stay on the same cobbles, one grey sky.
22. **The carry:** walk stop 5 → 4 with Snow, watching the tyre tracks just ahead: they move with the street, no second set fades in mid-step. In DevTools, `__chronos.viewer.carryLooks = false` brings back the plain swap for comparison.
23. **Borrowing:** at a styled stop, the next pano along the street gets a borrowed look a few seconds after you arrive (Network: `POST /looks/borrow`); walk there and it shows that look instead of the photo. No look-quota is used (the card's "left today" doesn't change).
24. **Reference:** at a pano with a borrowed look, **Make it here** (one look, ~115 Neurons): the new look matches its neighbour's style and sky, and replaces the borrowed one.
25. Snow while walking: the flakes keep falling smoothly through arrivals (before, they all jumped a few metres).
26. `python -m backend.eval.walk_consistency --looks snow --kind independent` then `--kind any` (or `--kind borrowed --keys ...`, see PLAN) prints the per-step numbers.

**Looks back (12-01)**
17. `L`: a look menu (Original, then ten presets under Photographic and Painted) and a "Your own look…" box. The seven new presets made on 12-01 were cleared with the rest of `data/panos`; make them for the review sheet (step 20, ~21 looks) and check: **Sunlight** (clear sky, hard shadows), **Autumn** (coloured leaves; known: the model added trees at the left), **Film noir** (black-and-white night, glowing lamps), **Watercolour**, **Oil painting**, **Ukiyo-e**, **Pixel art** (the street repainted, layout kept). For the painted ones Options → Photo detail is greyed out and there is no fog or falling snow.
18. Type "a foggy autumn morning" and press Enter (one look, ~115 Neurons): a foggy street in ~8 s, the status line names it in quotes. Typing alone sends nothing.
19. With a typed look active, open Tour: it offers no "Make … for all stops" until a preset is picked.
20. Make the review sheet: `python -m backend.eval.looks_sheet --presets sunlight autumn film-noir watercolour oil-painting ukiyo-e pixel-art --make` (stops 2, 5, 8; Watercolour exists at 2 and 5, so ~19 looks), then decide which presets stay.

**5c: instant grade and viewer effects**
11. Stop the backend, open demo stop 3, `L` → **Rainy night**: within a second the street turns to dusk-dark with a night sky, rain and fog, and the card says "showing a light version". `B` shows the original with no grade. Weather effects off removes it.
12. Backend on, a stop with no look yet, pick **Snow** (one look, ~115 Neurons): the grey grade shows at once, then the finished look fades in over it with no jump in brightness.
13. A pano with no depth yet (a new street, at once): Snow or Rainy night shows haze thickening towards the horizon instead of no fog.
14. Rainy night at 1440×860: far rain streaks fade out rather than flicker.
15. Open `http://localhost:5173/?debug`: a small overlay shows the frame time and pixel ratio. Hold ↑ to walk with Rainy night: about 16.7 ms. With DevTools → Performance → CPU 4× slowdown the ratio drops in 0.25 steps (floor 0.75) and recovers afterwards.
16. `.venv/bin/python scripts/visual_check.py 1657815338866363 --preset snow --views 0:-10:90 --out /tmp/check` saves screenshots (stop the backend first so a missing look is not made).

**4b: walk modes, preloading, rider hiding (12-03 … 12-06)**
31. ⚙ → Walking lists only **Depth warp** and **Original (jump)**. Press **J**: a short note says which; in Original each ↑ is a cut with a ~0.27 s dissolve and the view kept. J again: back to the depth warp. The choice survives a reload.
32. Open `http://localhost:5173/?debug#src=mapillary&pano=4306556579595747` (demo stop 1), wait ~2 s, then click the ↑ arrow a few times, a second apart: each step moves at once (overlay `start` ≈ 15 ms, one frame; it was ~42 ms) and the overlay's `walk:` count goes up in `depth`, never `proxy`. Hold ↑ for 10 s then ↓ for 10 s: no pause at any pano. `tex` stays around 15–18 and `pre` at most 8 however long you walk.
33. Off the route (a street you haven't visited): the first steps can use the proxy (no depth yet); after standing ~10 s, steps there use the depth warp too.
34. **Rider, demo route:** at each demo stop look straight down (`&pitch=-89` in the URL): the street, no cyclist. Already made (`nadir-v4`, with the 11 stops of the demo walk).
35. **Rider, off the route** (all made already):
    - `378199493808008`: a green helmet the AI mask never found; now cobbles.
    - `1045309900513475`: a grey disc painted by the camera; now street.
    - `1495706038133348` and `1516318759495352`: blue helmets whose neighbours are 10 m away; filled by LaMa from the street around (cobbles and lines carry on), no purple smear, no pasted car.
    - `192079672764963`: a camera on a car roof; cobbles instead of the roof.
36. A new pano off the route: its patch arrives ~5–10 s after its depth. `data/panos/<id>/nadir.json` says how it was made: `alignment` (per neighbour: score before/after, metres moved), `riderShare` vs `detectorShare` (how much more than the AI mask was found), and `fallback` with a reason when the street around was used instead.
37. ⚙ → untick hide the rider: the photographer comes back; tick it: gone.
38. Numbers: `python -m backend.eval.nadir_check --demo-route --segment` (rider pixels left 0 on all 10, seam ≈ 1.1); `python -m backend.eval.walk_consistency` (doubling ≈ 0.43°; PLAN 4b B has the table of the depth ideas that didn't beat it).
39. Snow looks made before a pano had its patch: `python -m backend.scripts.refinish_snow <pano>` re-finishes them on the patched photo (no model call).

**4c: demos, looks at the start, looks that follow you, LaMa (12-07)**
40. Open the app (it starts at demo stop 1), press **T**: the Tour card shows search beside its title, then **Demos** as three rows. With the demo route open (Route → Helsinki Market Square · 21 stops) and Look → Snow: the card says "Ready on all 21 stops" with a full yellow meter (hover it for the warp error), and the bottom shows ‹ ▶ › with the route's progress. Nothing wraps or crowds at 390 px wide.
41. **▶ Our walk:** "Loading the stops…", the view jumps to the start of the street looking along it, then walks 20 steps on its own in ~20 s without stopping, the note counting "Step k of 20". Smooth parallax, no rider when you look down mid-walk (drag down), no pause at any pano. With `?debug` the overlay ends at `depth 20 · proxy 0`. At the end you stand on the last pano; your own walk mode, speed and hide-rider settings are back (⚙).
42. **▶ Our walk in Snow:** the same walk, snowy on every step (one shared snowy street: the same snow on the same building from step to step), falling snow, no step that shows the plain photo. It plays with Photo detail 20% (owner: a little more detail), so cobbles and road lines show through the snow; ⚙/Looks → Options goes back to your own value afterwards.
43. **▶ The original:** the same 20 steps as Mapillary does them: each step a cut with a quick dissolve and no motion, at the same pace (~20 s), the rider visible when you look down, no colour easing.
44. While a demo plays, press ↑ or click its button again (■): it stops at once and walking is yours again. The demos also play with the backend stopped.
45. **Looks at the start:** reload the app (no `#` in the address) and pick each of the ten presets in Looks: each shows at once (stored). Step one pano ahead, back, or to the side streets: the look stays (borrowed for those four). `.venv/bin/python scripts/cache_looks.py --check` prints the table.
46. **Looks follow you:** somewhere new with a look on (e.g. a preset made at one pano): wait ~5 s, then step any way: the look is there instead of the photo. The console shows `[looks] no borrowed look` when a borrow was refused; then the look is made (one of the day's looks) while more than 10 are left.
47. **LaMa:** look straight down at `1495706038133348` (blue helmet), `192079672764963` (a car roof) and `1020008359441176` (a grey disc on a crossing): cobbles, road lines and the crossing's stripes carry on where the rider was, instead of a plain blur. `nadir.json` says `"fill": "lama"`. `python -m backend.eval.nadir_check --demo-route --segment` gives rider left 0 and seam ≈ 1.1; add `--telea` to compare with the old fill.
48. **New look:** every panel is near black, flat colours, no gradients; the current year, the picked look and Make are white with black text, the sun icon and progress bars yellow, Compare violet. The Tour card has one Look select (no Shared / Per stop) and no divider lines. At 390 px wide, start Compare: the bar sits above the credits, and every credit line stays readable.
49. **Look menu:** Looks (`L`) shows one menu instead of ten chips. Picking a preset shows it (outlined amber while on); Original goes back to the photo; a typed look shows as "Your own look". Nothing wraps at 390 px.
50. **Corner route:** Tour → Demos → **Corner**, then each demo: 20 steps off Pohjoisesplanadi, across the Esplanadi and on along Eteläesplanadi (two turns). **Our walk:** the colours stay steady as the streets turn and the light changes; **The original:** the same steps as cuts. **Our walk in Snow:** one snowy look on both streets (the same overcast light round the corners). Switching back to **Street** plays the first route.
51. **Smoother walking (12-07):** Tour → Demos → **Street** → ▶ Our walk: no hitch at any pano (before, one still frame about every second). **Corner** → ▶ Our walk: the view turns left with the street, then right, and ends looking along Eteläesplanadi; the turns ease in and out instead of jerking at each pano. Hold ↑ round any bend to the left: the view now follows it.
52. **Name and size:** the tab and the top bar say **#VibeWalk**; the left column is narrower (17rem) and the mini-map smaller (200 × 132 px). Details → Weather & sun has no Capture time menu and no "Show the sun" box, and no sun circle shows in the view.
53. **Landing page:** open `http://localhost:5173/landing/`. The hero wipes between the photo and Snow by itself; move the mouse (or drag on a phone) to take over. The headline reads "Walk any street. In any weather." Scroll: three facts (Depth, Weather, Looks), Walk (the app shot), Looks (five), and Open #VibeWalk, which goes to the app; no time-travel section (owner, 12-07). Credit for kino at the bottom. At 390 px the picture sits above the headline.

**Checks:** `pytest`; `cd frontend && npm test && npm run lint && npm run typecheck && npm run build`.

### Regression checklist (whole app)

- **Layout:** panorama fills the window; mini-map top right (`M`); one card at a time in the left column; ⚙ shows Imagery, Walking, Speed, Depth view, backend status, and the Walking options / Keyboard shortcuts folds; nothing at the bottom except credits until Compare; at 390 × 800 with Compare and Looks → Options open, nothing overlaps; the spinner lists tasks and Cancel works.
- **Map and viewer:** a click on coverage loads the nearest pano; drag, zoom and keys work; horizon level, north correct; reload reopens the same spot; credits visible.
- **Walking:** one step per arrow click; held ↑ walks without stopping and brakes on release; Shift + ↑ glides; ⚙ → Speed survives a reload; no bob; turns with the street; motion blur only while moving; the next pano's rider never shows on the street ahead; stays in one capture year; crossing to another capture eases its colours; ⚙ → Walking offers only Depth warp and Original (jump); **J** switches and shows a short note; in Original each step is a cut with a ~0.27 s dissolve, no motion, view kept; `?debug` counts steps as depth / proxy / jump.
- **Depth:** `V` shows depth with no seam; with the backend stopped the menu says offline and walking still works.
- **Time travel:** several years at Market Square; switching keeps the view; Compare blends and wipes, `,` `.` nudge; both photographers credited.
- **Weather and sun:** weather, local time and sun ring on the visible sun (2019, 2024, 2025); the time check corrects 2019 and 2023 by −3 h; manual choice remembered.
- **Looks:** grow in from the ground; Weather effects work; Options → Strength and Photo detail blend the look with the photo (start at 100% / 0%); `B` fades; a styled spot shows its look on return, offline too.
- **Tours:** search flies there; routes draw with amber finished stops; Prev/Play/Next walk them; Follow street and Record my walk build routes; Cancel stops a tour job.
- **Export:** saves the pano; ⚙ → Imagery → Local opens it.

## Known issues

**Data and depth**
- `captured_at` is often local time labelled UTC; the capture-time check fixes it per sequence only when the sun is visible.
- Vector-tile IDs above 2^53 are corrupted, so only Graph API IDs are fetched; Graph latency grows with the bbox (1–7 s), so queries stay small and areas are prefetched.
- Where Mapillary has no reconstruction, depth keeps the 2.2 m ground scale (≈ 1.5× too short for facades). Objects right next to the camera can still double mid-step (remaining walking doubling ≈ 0.75°).
- Depth isn't computed while walking (jobs wait for 1.2 s standing still), so a first walk off the precomputed route can use the proxy warp.
- Rider mask: AI-made, can miss a bag or an arm; a little rider can show just under the path.
- **The street under the rider (`nadir-v4`, 12-07):** made from photos 3 m away, so it's softer than the photo.
  - Where the neighbours can't be lined up (10 m apart, or GPS too far off), or their street doesn't fit, LaMa fills the rider's area from the street around it (18 of 28 panos in the off-route sample): textured, but invented. A camera on a car can be only half covered (952386368903336: the car reaches beyond the 55° the fill looks at).
  - A rider off to the side of straight down that the AI mask misses entirely is only partly covered (996893431299093). A shadow not touching the rider stays.
  - A pano gets its patch only once it and a neighbour have depth, ~5 s per patch; it's made once.
  - Painted looks made before the patch still show the rider (Snow can be re-finished: step 39).

**Weather**
- ERA5 weather (~25 km, hourly) can disagree with the photo; without Open-Meteo the time zone is a longitude guess. `suncalc` pinned to 1.9.0.

**Time travel**
- Objects present in only one year ghost in Compare; yaw nudges last only for the session.

**Looks and tours**
- **Cloudflare's daily allocation does not reliably reset at 00:00 UTC:** on 12-01 at 04:00 UTC, with nothing spent that day, it answered "you have used up your daily free allocation of 10,000 neurons" (a later reset, or another user on the account). The ledger then records the day as used up.
- Free quota ≈ 85 looks a day (≈ 115 Neurons each). A shared-street tour still needs one call per stop (keyframes plus each stop's own look for its near ground). Our Neuron ledger undercounts: on 11-30 Cloudflare reported its daily limit reached while the ledger showed 6,296 / 10,000, so the "looks left" count is optimistic late in the day.
- Shared street: some mid-distance things seen at a slant stretch (a red streak from a car, a teal patch on a roof), and a lamp post right beside the camera can look semi-transparent.
- Looks are low quality up close: the model sees the whole pano at 496×240 and the result is upscaled ~14× on screen. Prompts v3 ask for textured snow; more sharpness needs tiled views (PLAN 5b item 1, ~4× quota). Small things (signs, people) can change between stops; the rider is restyled too (hidden while walking).
- Shared street: the ground right under each stop is that stop's own look, so it can differ slightly between neighbours; a keyframe's errors are copied to every stop that uses it. Single looks from the Looks card are not shared.
- Tour stops not exported locally are fetched from Mapillary by the backend (token in `.env`). A tour's "sun at capture time" is the first stop's.
- **Walking looks (12-01):** a borrowed look's near ground under the camera is stretched from a neighbour's distant view (visible streaks in painted styles; in Snow, softer tracks); where no neighbour saw a surface, the colour-matched photo shows. Borrowed looks are made once from whatever neighbours had looks then; a newer look nearby doesn't remake them. Snow still changes ~12 per step on average (the buildings are each pano's own photo by design; the photos alone differ by 15.9). The carry is look → look only: onto a pano with no look it left hard-edged photo patches, so that case keeps the plain crossfade. One 50 ms frame in a 4 s walk in headless Chrome.
- Cloudflare stopped taking calls on 12-01 afternoon ("free looks used up") while our ledger showed ~4,400 Neurons (the ledger undercounts, as before).

**UI and tooling**
- The compare bar can cover a nav arrow when looking down; year dots on the map appear at zoom ≥ 15.
- The dev plugin can write to `data/panos/`: don't run Vite with `--host` on an untrusted network. The build warns about a chunk over 500 kB.
- Saving any `.py` file restarts the `--reload` backend and kills running jobs (12-07: it killed a tour a third of the way in; tours resume).
- **Demos:** the Snow demo had two slow frames in headless Chrome (one 167 ms, likely a look uploaded at a step start). A demo's look stays on screen after it ends (your other settings come back). The photos still come from Mapillary: the demos need the internet, not the backend. The first demo after opening the app waits a second or two for the stops to load.

## Decisions log

| Date | Decision | Why |
|---|---|---|
| 11-20 | Free services only (Mapillary, MapLibre/OpenFreeMap, Open-Meteo, Nominatim); MPS on the owner's Mac | No budget; Mapillary has exact timestamps, SfM poses and CC-BY-SA |
| 11-20 | Helsinki Market Square, demo sequence `nwixHmVg87G1YMDtRul9QI` (20 stops, ~101 m) | 8 years at several spots, reliable timestamps |
| 12-01 | Demo route: 10 consecutive panoramas, 3.0–3.1 m apart (~28 m, same start); old tours dropped from `demo.json` (`make_demo` keeps only tours for exactly its stops) | Owner: 10 stops, as close as possible. The camera took one every ~0.76 s, so 3.1 m is the closest; the old route skipped 14 of the 34 and had 6 m steps. Walking measured steadier: doubling 0.43° (0.75° on the old route), pop area 7.6% (29%). Tours cost ~10 looks instead of ~20 |
| 11-20 | Orientation from `computed_rotation`; `getLinks()` split from `getMetadata()`; links = sequence + best pano per 45° sector | Reproduces compass to 0.1°; first image 5.3 s → 1.2 s; arrows at junctions |
| 11-20 | Local source and Export through a Vite dev plugin; transitions as pure `frame(t)` functions; full resolution streamed in strips | Works without a backend; testable; no 230 ms upload stalls |
| 11-21 | Year alignment by gradient NCC per sequence; history from the cached link area | Median 0.4–0.9° error; no extra requests |
| 11-22 | Stage 4 before 3; depth = Depth Anything V2 on 10 views + SegFormer sky + 2.2 m ground scale; 16-bit cm PNG; depth warp = displaced sphere meshes | Seam-free in 2–3 s; one format everywhere |
| 11-23 | Depth jobs only after 1.2 s standing still; worker decode; link areas prefetched; Compare re-projects through depth × a searched per-pair scale | Walking stutter and pauses removed; facades line up across years |
| 11-24 | Weather via Open-Meteo with zone names for local time; capture-time check by hypothesis test on the clipped sun | Exact daylight saving; blind sun detection failed |
| 11-24 | UI redesign (full-window panorama, glass panels, one activity pill); cheap screen-space weather effects dropped | Owner's requests |
| 11-24 | Local looks: SD 1.5 + ControlNet with our own loop and wrap-around convs; relighting by a shading composite, not IC-Light; looks found by exact params | 65 s, seamless; IC-Light needs another base model |
| 11-24 | Tours: one job per route × look, stops published as they finish; warp-and-refine consistency | Warp error 18.3 → 14.3 |
| 11-28 | Walking as motion (cruise through panos, brake on release), next pano loaded mid-step; colour grading across captures; nearly opaque glass | Owner: walking not seamless, light jumps, top bar flicker |
| 11-29 | 6b: walking pace on Hermite curves, no body motion, rider mask `rig.png`, looks drawn over the photo, weather presets per region, calmer UI, years in the capture card | Owner's realism and UI requests |
| 11-29 | 5b: looks on Cloudflare Workers AI (FLUX.2 [klein] 4B), three presets, `LookParams.engine = "hosted"`, no prompt/Light/Quality; regions blend dropped for hosted looks | Local looks too slow; 8–22 s and ~115 Neurons a look; `engine` keeps old cache keys apart |
| 11-29 | Stages 5, 6, 6b approved; 6c before finishing 5b; 5b and 6c in two sessions on `main`, each committing only its own files | Owner's requests |
| 11-29 | 6c A: depth fitted to Mapillary's `sfm_cluster` points in the depth job (raw kept); walking measured by tracked corners at the step midpoint | Our poses are the reconstruction's; our depth was ~1.5× too short in its frame. Dense flow and depth gaps overstated the ground |
| 11-29 | 6c A: no fused mesh, geometry warp mode or pose refinement | Fusing halved depth disagreement but not the doubling; exact positions gave the same numbers |
| 11-30 | 6c B: shared street = keyframes (each shown the street so far) + every stop baked from them, closest keyframe per surface, own look (with the shared view as reference) where keyframes saw the surface poorly | Owner's "one appearance map" idea. Baking only from keyframes smeared the near ground and copied riders, so each stop keeps one call for what only it sees well |
| 12-01 | Snow composite v5: holes in the model's snow beside objects on the ground are filled (per hole: touches something not up-facing, below the horizon, not next to sky; pixels whose photo colour matches the street just outside, by median/MAD in an opponent colour space) | Owner: the bare street peeked through around a bollard. The model draws near objects off and too big, so its no-snow blob was wider than the real object. Ruts on open ground stay (filling them turned them into outlines); a grey lamp post against the sky was erased in a first try |
| 12-01 | The street under the rider from the neighbours' photos (`nadir.png`), not a blur or AI inpainting; the backend uses the cleaned photo for every new look | Owner: the photographer shows at the bottom of the screen. The rider mask covered 32° below the horizon down, the viewer's blur only 54° down. Neighbours 3 m away saw the ground with no one on it: 96–100% of the rider's area comes from them on the demo stops. Requiring their depth to agree with the assumed ground left 71% empty (true ground height 1.9–2.1 m, not 2.2), so only occlusion is checked, and the height is measured per pano. A Poisson blend was tried for the colour step at the edge and dropped: the step came from a bug (colour match measured inside the rider), fixed by a local gain on the ground around it |
| 12-01 | Consistent looks while walking: borrowed looks (bake from styled neighbours, no model call), neighbour as reference for new looks, the previous look carried across steps in the viewer, sky from the oldest source; no per-region colour matching | Neighbouring looks were made apart and swapped mid-step. Measured on demo stops 1–8: look change per step 17.7 → 11.7 (Snow), 16.3 → 7.6 (Watercolour), sky 7.5 → 1.5. Region colour matching was measured, not built: the per-region mean colour shift was mostly 0–7 against a difference of 12–46, so it would remove little |
| 12-01 | Borrowed Snow keeps the neighbours' finished snow on up-facing surfaces (`snow_on_photo(trusted=…)`) | Re-deciding snow against each pano's photo moved it between panos (look change 14.0 → 13.2 with it) |
| 12-01 | The carry runs look → look only | Onto a plain photo it showed hard-edged photo patches where the previous pano saw nothing |
| 12-01 | The seven cut presets and the prompt box back, on the hosted model; `HOSTED_VERSION` unchanged; typed looks take their fog and wet ground from the model; tours take presets only; painterly looks never get photo detail or effects | Owner asked for them back. No existing prompt changed, so no bump (a bump would orphan every stored look). The model painted fog for "a foggy autumn morning" despite "calm clear air" in the wrapper, so viewer fog on top would double it. The `test` branch showed painted styles read as filtered photos with the photo's detail on top |
| 12-01 | Strength and Photo detail sliders back (Looks → Options) | Owner's request; a look still starts whole (100% / 0%) |
| 12-01 | Snow composite v4: the model's picture registered to the photo (affine ECC), snow only on up-facing surfaces or at ground height (from depth), the sky as the look's colour only, input exactly 2:1, no footprints in the prompt; model pictures kept (`<key>.model.jpg`, `refinish_snow`) | Real looks came back squashed ~4% and shifted ~5% (doubled crossings, a ragged horizon), posts were eaten, the model's roofs floated in the sky, footprints were giant |
| 12-01 | Stage 5c built from the `test` branch: instant grade on the plain photo (fades out under the look, stays as a light version when none can be made), fog without depth, rain ≥ 1.5 px, dynamic resolution, `?debug`, `scripts/visual_check.py` | Owner asked for the new PLAN ideas; no snow cover or wet ground (rejected 12-01) |
| 12-01 | No overlay: a look is a finished picture (Strength and Photo detail removed). Snow is put on the actual photo in the backend (`pipeline/snow.py`): photo pixels toned to the look's light, the model's snow where it painted snow (mask snapped to photo edges), its sky; full-resolution upload, capped at 4096 px | Owner: an overlay makes no sense; the snow has to be on the actual photo and the city must look the same as the original |
| 12-01 | Viewer snow layer (photo facades at Photo detail 90%, settled snow from depth) tried and reverted | Owner: the viewer's snow looks bad; keep the falling snow, take the snow from the model |
| 12-01 | Hosted prompts v3: no baked falling snow, rain streaks, haze or steam; Snow asks for trampled, uneven snow with ruts, slush, footprints and banks; crisp, saturated lights at night | The viewer draws falling snow, rain, fog and glow (baked in at 496 px they smear and double up); the owner's complaint was flat white snow |
| 12-07 | Stage 4c: three demos on a new 21-pano route (`demo-walk`), played by the app itself at half of glide speed (owner: 50% slower); the original paced like a depth step | The owner wants to show the three side by side; the same route, view and pace make it a fair comparison. The 10-stop `demo` route stays for the evals |
| 12-07 | LaMa (big-lama, Apache-2.0, TorchScript from Hugging Face) fills under the rider; Telea stays as the fallback | Owner's choice (4b C6): the soft fill had no texture; LaMa continues cobbles and lines in 0.6 s on MPS |
| 12-07 | Looks follow you: the links ahead, behind, left and right get the look (borrow, else made with a reference while > 10 looks are left) | Owner: the look shouldn't change to normal when moving. Borrowing costs nothing; the reserve keeps the quota for the owner's own looks |
| 12-07 | The nine looks already stored at the start pano (12-01) kept, not remade | Straight down they show the model's own swirl, not the rider; remaking costs quota for no visible gain |
| 12-07 | A new theme laid over the old styles at the end of `style.css`: near-black panels, white for what's on, yellow for the sun and progress, flat colours | Owner, over three rounds ("prettier"; "black and beige, no gradients"; "too much like Claude: yellow and white, blacker"). One block is easy to judge and to undo; colour meanings kept (the sun's amber became yellow) |
| 12-07 | Walking: the view follows left turns (signed angles; it ignored them before), eased over 0.3 s; demos start each step without a timer | Measured per frame on the corner route: peak turn 65 → 33°/s, jumps at each pano ≤ 2°/s; the straight demo lost a frame at every pano |
| 12-07 | The app is called #VibeWalk on screen; the repo and code names stay | Owner: "do not change the repo name or anything" |
| 12-07 | Landing page at /landing/ (its own Vite page), the app stays at / | Scripts and links open the app at /; the landing page links to it |
| 12-07 | Capture-time menu and sun marker removed from the app | Owner's request; the automatic time check stays, as the weather depends on it |
| 12-07 | Tours are always Shared; the Consistency choice left the Tour card | Owner: "I only need the shared". Older per-stop tours stay in the route files but aren't shown |
| 12-07 | Experiment models deleted (SAM ViT-B, SAM 2.1 small, Depth Anything V2 Large; 1.7 GB) | Owner's choice; the app never used them |
| 12-03 | Two walk modes only: Depth warp and Mapillary's own cut (Original); proxy and crossfade stay as fallbacks, not choices | The report compares our warp with what street viewers do; the cut copies MapillaryJS's motionless transition |
| 12-05 | Tap anywhere to move removed | Owner: not useful enough |
| 12-06 | Preloading: 8 decoded panos (ahead, behind, other links, one more step each way), 2 at a time, the two likeliest uploaded to the GPU while standing; a held key decodes the step after the current one first | Steps waited ~42 ms to decode and upload; now they start in the next frame. Also fixed a leak of 2 GPU textures per step |
| 12-06 | Rider hiding v3: neighbours lined up on fine texture around the rider (shadows excluded), riders found where the photo disagrees with the lined-up neighbours, patches checked looking down, a bad patch replaced by a fill from the street around (not the blur) | Off the route positions were 1–2.5 m off and the AI mask missed helmets. A static per-sequence mask failed (frames are levelled, the rider moves), SegFormer and SAM couldn't segment helmets from above. The viewer's blur didn't hide a large helmet, so a soft fill beats it |
| 12-06 | Depth-warp ideas 1, 2 and 10 not adopted | Each made mid-step doubling worse on the demo route (0.46–0.50° vs 0.43°); Large is also 2× slower and CC-BY-NC |
| 11-30 | Docs reorganised: PLAN summarises approved stages, HANDOFF tests only open stages plus one regression checklist, README is setup only | Owner: simpler, shorter, no repetition |
| 11-30 | 5b: hosted looks get their own job lane; viewer defaults stay in the frontend (offline); no procedural snow on top of hosted Snow; CLIP review check per preset (Snow judged on realism) | A 10 s look waited minutes behind GPU jobs; the hosted Snow already covers up-facing surfaces; Snow's complaint was realism, and "white paint" vs snow was not separable for CLIP |

## Next steps

- **Stage 4b + 4c review** (steps 31–53): play the three demos, walk both modes, check the rider (now LaMa-filled off the route), the looks at the start and that they follow you. Pick which viewer-side depth-warp ideas to try next, if any (PLAN 4b B: 4 layered depth, 5 moving things, 9 mesh detail; they need a frame-based measure first). Tag `stage-4b` and `stage-4c` on approval.
0. **Walk the consistent looks** (steps 21–25) and approve or send back; tune `BORROW_MAG` (near-ground smear) and `CARRY_FADE_MS` by eye if needed.
1. **Snow review:** look at Snow at stop 5 (step 7, already made) once Cloudflare accepts calls again (delete `data/eval/quota.json` if the card still says used up), then the owner reviews it. If it's still flat or soft: PLAN 5b item 1 (tiled views, ~4× quota, owner decides). If approved: remake the demo Snow tour.
2. Owner reviews Rainy night and Cyberpunk (step 7); tag `stage-5b` / `stage-6c` on approval.
3. The demo route has no tours since it became 10 stops (the old Snow tours were for the 20-stop route and their images were cleared): make Snow shared street once quota allows (~10 looks).
4. 5b open items: demo-route Rainy night and Cyberpunk in shared-street mode, one per day after 00:00 UTC (≈ 2,500 Neurons each; POST /tours with the demo route, `consistency: "shared"`); then `python -m backend.eval.looks_sheet --make` for the owner's review sheet (stops 2, 5, 8).
5. Stage 7: change highlighting (reuse Compare's depth re-projection).
6. Push `main` and the tags when wanted.
