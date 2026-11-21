# HANDOFF: current status

Living document. Update it at the end of every stage (see the ritual in [CLAUDE.md](CLAUDE.md)).

## Current state

- **Stage:** planning done (PLAN.md v3); **waiting for approval to start Stage 0.**
- **Last updated:** 2026-11-20
- **What exists:** `PLAN.md`, `CLAUDE.md`, `HANDOFF.md`, `.gitignore`, `.env.example`, an empty `.venv` (Python 3.12.5). No app code yet. Repo folder: `~/Downloads/chronos-view-v2` (no GitHub remote yet).

## Stage status

| Stage | Status | Tag |
|---|---|---|
| 0 Scaffold + coverage spike | not started | – |
| 1 Foundation | not started | – |
| 2 Time travel | not started | – |
| 3 Weather + sun | not started | – |
| 4 Backend + depth + walking | not started | – |
| 5 Relight + stylize | not started | – |
| 6 Consistency + precompute | not started | – |
| 7 Change highlighting | not started | – |
| 8 Evaluation + study | not started | – |
| 9 Extras | not started | – |

## How to test what exists

Nothing runnable yet.

## Known issues

None yet.

## Decisions log

| Date | Decision | Why |
|---|---|---|
| 2026-11-20 | Free services only; no services that need a card | No budget |
| 2026-11-20 | Mapillary for imagery, MapLibre + OpenFreeMap for the map; Google dropped | Free, no card; Mapillary has exact timestamps and SfM poses; CC-BY-SA allows ML derivatives |
| 2026-11-20 | Team's previously downloaded panoramas not used | Owner's choice |
| 2026-11-20 | Compute on Apple Silicon via MPS (M3 Pro 36 GB; teammate has M5); Colab optional | Free, enough memory for SD1.5 / ControlNet / IC-Light |
| 2026-11-20 | Test city chosen by measured multi-year Mapillary 360° coverage (Berkeley not required) | Making the idea work and look good matters more than location |
| 2026-11-20 | No ethics approval needed for the user study | Owner confirmed |
| 2026-11-20 | Single work track; staged hand-offs via CLAUDE.md + HANDOFF.md | Any teammate can pick up a stage |
| 2026-11-20 | Python 3.12 venv at repo root `.venv`; Node 22 | Available on the dev machine |
| 2026-11-20 | Repo renamed to `chronos-view-v2` (folder + future GitHub repo) | Owner already has a repo called `Chronos-View` |

## Next steps

1. Owner approves PLAN.md v3.
2. Start Stage 0: scaffold frontend and backend, `.env.example`, coverage spike across candidate cities, then choose the city and demo route.
3. Owner needs a free **Mapillary client token** (mapillary.com → Developers → register an app) to put in `.env` before the spike.
