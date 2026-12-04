# Stage 0 coverage spike: results

**Decision: Helsinki, Market Square (Kauppatori).** Start location `60.16786, 24.95529`. Backup: Berlin (Köpenicker Str. / Heinrich-Heine-Platz).

Run on 2026-11-20. To reproduce, see [How to re-run](#how-to-re-run).

## Method

- [`scripts/coverage_spike.ts`](scripts/coverage_spike.ts) reads Mapillary **z14 vector tiles** for a 2 km radius around each candidate and keeps the `image` features with `is_pano = true`.
- **Multi-year spot:** a 10 m grid cell where panos from ≥ 2 capture years lie within 15 m.
- **Route candidate:** 20 consecutive panos in one sequence. Panos less than 3 m apart are dropped as near-duplicates, and a jump of more than 40 m starts a new route. A stop counts as multi-year if a pano from another year lies within 15 m. Routes are ranked by multi-year stops, then by mean years per stop.
- **Score:** `≥2-yr cells + 3·(≥3-yr cells) + 10·(best route multi-yr stops × mean yrs/stop)`. It's a rough sort; the final pick also used the visual checks below.

## Ranked cities (radius 2 km)

| # | City | Panos | Seqs | ≥2-yr cells | ≥3-yr cells | Max yrs at a spot | Best route: multi-yr stops, mean yrs/stop | Score |
|---|---|---|---|---|---|---|---|---|
| 1 | San Francisco downtown | 142,319 | 1,694 | 27,381 | 18,114 | 6 | 20/20, 5.5 | 82,823 |
| 2 | Seattle downtown | 335,467 | 2,688 | 25,202 | 15,429 | 8 | 20/20, 8.0 | 73,089 |
| 3 | Amsterdam centre | 95,051 | 1,080 | 22,441 | 7,107 | 5 | 20/20, 5.0 | 44,762 |
| 4 | Berlin Mitte | 36,060 | 367 | 13,056 | 6,991 | 7 | 20/20, 6.6 | 35,349 |
| 5 | **Helsinki centre** | 53,744 | 419 | 8,837 | 4,442 | **8** | 20/20, **7.8** | 23,733 |
| 6 | Zurich centre | 20,965 | 230 | 5,073 | 3,388 | 5 | 20/20, 5.0 | 16,237 |
| 7 | Tokyo Marunouchi | 57,355 | 487 | 4,548 | 1,965 | 6 | 20/20, 5.5 | 11,533 |
| 8 | Paris centre | 17,118 | 129 | 3,453 | 1,224 | 5 | 20/20, 4.4 | 8,005 |
| 9 | Copenhagen centre | 21,813 | 187 | 689 | 19 | 3 | 20/20, 2.5 | 1,236 |
| 10 | Berkeley campus | 504 | 11 | 0 | 0 | 1 | 0/20 | 0 |

**Conclusion:** every big city has far more coverage than we need. Volume therefore stopped being the deciding factor. The deciders were **year depth per stop**, **timestamp reliability** and **how good the scene looks**. Berkeley has no multi-year 360° spots at all.

## Visual checks

[`scripts/spike_contact_sheet.py`](scripts/spike_contact_sheet.py) fetches every year's pano at a city's top spot and rotates each one so world yaw 0 (north) sits at the centre column. Images are in `data/spike/sheets/` (gitignored, regenerable).

### Heading convention: verified

The rotation uses `yaw = heading + (u − 0.5)·360°` with `heading = computed_compass_angle`. Everything lines up across years even when the headings differ widely between rows:

| City | Headings at the spot | Result |
|---|---|---|
| Berlin | 115°–343° across 7 years | Same corner building on the north line in every row |
| Seattle | 217°, 237°, 329°, 332° (vehicle captures) | Aligned within a few degrees |
| Amsterdam | 0°, 60°, 83°, 295° | Hotel and Centraal Station stay put |
| Helsinki | 78°–326° | City Hall and Presidential Palace aligned |

A sign error or an offset error would scatter these rows, so the convention in `core/geo.ts` is confirmed. Pedestrian panos that sit off the road (e.g. on a pavement 10–15 m away) show expected parallax. Stage 2's yaw refinement and the wipe mode handle that.

### Image quality

- All finalists are true 2:1 equirects (`camera_type` `spherical` or `equirectangular`), from 4096×2048 up to 11000×5500.
- Every capture has a nadir occlusion: car roof, bike frame, rider or logo plate. SF has large company logo plates (märker), and Helsinki's 2026 route is bike-mounted, so the rider is visible.
- Faces are blurred by Mapillary as expected.

### Timestamps: often wrong, per creator

[`scripts/spike_timestamps.py`](scripts/spike_timestamps.py) compares the sun altitude at `captured_at` (read as UTC, per the Mapillary docs) with the sky brightness in the photo. The table counts "night-time timestamp on a daylight photo" cases at the multi-year spots:

| City | Implausible |
|---|---|
| San Francisco | **22 / 41** |
| Seattle | **19 / 60** |
| Helsinki | 1 / 59 |
| Berlin | 0 / 51 |
| Amsterdam | 0 / 40 |

That isn't the whole story. A **sun-position check** on the Helsinki sheet, using the predicted sun column against the visible sun, shows **2024 and 2025 matching within about 5°**. However, **2021 is off by about 150°**, and shifting it 3 h earlier matches exactly. 2018 and 2019 look shifted too. So some creators/cameras store **local time labelled as UTC**.

In Europe this shifts the time by +1–3 h and usually stays in daylight; in the US it shifts by 7–8 h and often lands at night, which is why US cities look so much worse.

**Implication for Stage 3:** we need a per-pano time correction. There are only two candidates (stored time, or stored time minus the local UTC offset). Pick between them with the sun visible in the image or the shadow direction, and store it as `timeCorrection` in `meta.json`. Europe degrades gracefully even without it.

## Why Helsinki

- **Most years per stop of any city that has reliable timestamps:** 8 years (2017, 2018, 2019, 2021, 2023, 2024, 2025, 2026) at six separate spots, and 7.7 years per stop along the chosen route. Seattle matches this, but its timestamps are much worse.
- **Iconic and good-looking:** Market Square with City Hall, the Presidential Palace, the Stone of the Empress obelisk and the harbour. Sunny captures with crisp shadows suit the Stage 3 sun-marker check and Stage 5 relighting. The obelisk and the open square give clear parallax for depth-warp.
- **Heading convention verified** at this exact spot.
- **Trade-offs:**
  - Almost all captures are May–September, so there's little seasonal or snow variety. Creative mode covers that.
  - The chosen 2026 sequence shows the cyclist's back in the nadir. Stage 6 can swap in another year's sequence along the same stretch.

Berlin is the backup. It has 7 years, includes winter captures (Dec 2021, Jan 2022, Dec 2023), has clean timestamps and a pleasant street corner, but it's less iconic.

## Demo route

**Helsinki Market Square, sequence `nwixHmVg87G1YMDtRul9QI`** (2026-05-05, by `kino`, 7680×3840). Since 12-01: **10 stops, every panorama of the sequence, ~3.1 m apart (~28 m)**, running west along the square past City Hall. The camera took a panorama every ~0.76 s, so these are as close as stops can be here.

| | |
|---|---|
| Start | `60.16785, 24.95533` (an 8-year spot: 2017–2026) |
| End | `60.16784, 24.95484` |

Pano IDs in order (read by `backend/scripts/precompute_depth.py` `demo_route_ids`):

```
984020397915259 4306556579595747 1524947362563592 1726553675372627 1097441593455620
1873157123301745 1209583347769177 2063500207608032 842108448942899 979065667837489
```

Stage 6 turns this into `data/routes/demo.json` (`python -m backend.scripts.precompute_route --make-demo`). It can be extended west along the same sequence (34 panoramas over the original 101 m) or east along the harbour, where the six 8-year spots continue.

### Earlier demo route (20 stops, until 12-01)

The first demo route took 20 of the sequence's 34 panoramas over ~101 m (to `60.16780, 24.95347`), so half its steps were 6 m; other years at its stops: 2017–2025 (mean 7.7 per stop). The results measured on it in PLAN and HANDOFF (stops 3, 8, 14; stops 1–8) used these IDs:

```
984020397915259 1524947362563592 1097441593455620 1873157123301745 2063500207608032
979065667837489 1609477401180634 1657815338866363 2036799503594150 981346650946316
862770033502438 2087561951810797 1621802525605072 1456103472404241 973878238567771
1320984976616228 1250014946911299 1400741415407516 1865228450825708 979593971290413
```

### Multi-year spots in Helsinki (for the time-travel demo)

| Lat, Lng | Years |
|---|---|
| 60.16780, 24.95364 | 2017 2018 2019 2021 2023 2024 2025 2026 |
| 60.16784, 24.95513 | 2017 2018 2019 2021 2023 2024 2025 2026 |
| 60.16740, 24.95267 | 2017 2018 2019 2021 2023 2024 2025 2026 |
| 60.17435, 24.96202 | 2017 2018 2019 2021 2023 2024 2025 2026 (Kalasatama area) |
| 60.17237, 24.93879 | 2016 2017 2018 2019 2021 2024 2026 |

## Gotchas found

1. **Vector-tile IDs above 2^53 are corrupted.** `@mapbox/vector-tile` decodes the int64 `id` as a JS number, and about 2–5% of current IDs are 17 digits. The spike only counts them, but Stage 1 must take IDs from the Graph API (JSON strings) for anything it fetches. One of Berlin's backup route IDs (`27734327899590452`) is affected. The Helsinki route is not.
2. **Some images have no thumbnail fields** (still processing or removed). Skip them.
3. **The python.org macOS build has no CA certificates.** The scripts use `certifi`.

## How to re-run

```bash
cd scripts && npm install && npx tsx coverage_spike.ts          # add --city "Name:lat,lng", --radius 1500, --only
cd .. && .venv/bin/python scripts/spike_contact_sheet.py "Helsinki centre"   # SPOTS=3 for more spots
.venv/bin/python scripts/spike_timestamps.py "Helsinki centre" "Berlin Mitte"
```

Tiles are cached in `data/spike/tiles/`, so re-runs are offline. Delete that folder to refresh.
