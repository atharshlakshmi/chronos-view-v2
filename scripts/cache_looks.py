"""Store every look at the pano the app opens at (Stage 4c C), and the same look for the panos
one step ahead, behind, left and right of it (Stage 4c D), by driving the app itself in
headless Chrome: the stored looks are exactly the ones the app asks for.

    .venv/bin/python scripts/cache_looks.py                  # all ten presets at the start
    .venv/bin/python scripts/cache_looks.py --presets snow autumn
    .venv/bin/python scripts/cache_looks.py --pano 984020397915259 --check   # only report

Needs the dev server (npm run dev) and the backend. Uses the free hosted quota: one look per
preset not stored yet (neighbours are borrowed, no quota, unless borrowing is refused and more
than 10 looks are left today). Run it again to fill gaps; stored looks are reused.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

import websockets

sys.path.insert(0, str(Path(__file__).parent))
from visual_check import PORT, Page, launch  # noqa: E402

PRESETS = ["snow", "rainy-night", "cyberpunk", "sunlight", "autumn", "film-noir",
           "watercolour", "oil-painting", "ukiyo-e", "pixel-art"]


async def settle(p: Page, timeout: float) -> bool:
    """Wait until the app makes and borrows nothing for 4 s (true) or the timeout passes."""
    end, quiet = time.time() + timeout, 0.0
    while time.time() < end:
        busy = await p.js("window.__chronos.looks.busy")
        quiet = 0.0 if busy else quiet + 1.0
        if quiet >= 4:
            return True
        await asyncio.sleep(1.0)
    return False


async def report(p: Page, presets: list[str]) -> None:
    """Which panos (start + the four around the view) have each preset stored."""
    rows = await p.js(f"""(async () => {{
      const c = window.__chronos, looks = c.looks;
      const here = looks.d.current();
      const yaw = c.viewer.getView().yaw;
      const around = (await import('/src/looks/LooksController.ts')).linksAround(here.links, yaw);
      const metas = [here, ...await looks.d.nearby(here)].filter((m, i, a) =>
        i === 0 || around.some((l) => l.panoId === m.panoId));
      const out = [];
      const saved = looks.vibe;
      for (const preset of {json.dumps(presets)}) {{
        looks.vibe = {{ ...saved, preset, prompt: '' }};
        const row = [preset];
        for (const m of metas) {{
          looks.lists.delete(m.panoId);
          const info = await looks.lookFor(m);
          row.push(info ? (info.params.consistency || 'own') : '-');
        }}
        out.push(row);
      }}
      looks.vibe = saved;
      return {{ ids: metas.map((m) => m.panoId), rows: out }};
    }})()""")
    if not isinstance(rows, dict):
        print("report failed:", rows)
        return
    ids = rows["ids"]
    print("panos:", ", ".join(f"{i}={x}" for i, x in enumerate(ids)), "(0 = start)")
    for r in rows["rows"]:
        print(f"  {r[0]:<13}", " ".join(f"{c:<9}" for c in r[1:]))


async def run(a: argparse.Namespace) -> None:
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as profile:
        chrome = launch(profile)
        try:
            req = urllib.request.Request(f"http://localhost:{PORT}/json/new?about:blank", method="PUT")
            tab = json.loads(urllib.request.urlopen(req).read())
            async with websockets.connect(tab["webSocketDebuggerUrl"], max_size=2**27) as ws:
                p = Page(ws)
                await p.call("Runtime.enable")
                await p.call("Page.enable")
                await p.call("Emulation.setDeviceMetricsOverride", width=1440, height=860, deviceScaleFactor=1, mobile=False)
                await p.call("Page.navigate", url=f"{a.url}/" + (f"#src=mapillary&pano={a.pano}" if a.pano else ""))
                await p.wait(8)
                start = await p.js("window.__chronos.looks.d.current()?.panoId")
                print("start pano:", start)
                # Backend online (polled every 15 s) before anything is asked.
                for _ in range(30):
                    if await p.js("window.__chronos.looks.online"):
                        break
                    await p.wait(1)
                if not a.check:
                    for preset in a.presets:
                        t0 = time.time()
                        await p.js(f"window.__chronos.looks.setVibe({{ preset: '{preset}', prompt: '' }}, true)")
                        await p.wait(3)
                        ok = await settle(p, a.timeout)
                        shown = await p.js("window.__chronos.looks.isShowingLook(window.__chronos.looks.d.current().panoId)")
                        print(f"{preset}: {'look shown' if shown else 'NO LOOK'}, "
                              f"{'settled' if ok else 'still busy'} after {time.time() - t0:.0f} s", flush=True)
                await report(p, a.presets)
                bad = [x for x in p.logs if "error" in x.lower() or "exception" in x.lower()]
                if bad:
                    print("console:", *bad[-8:], sep="\n  ")
        finally:
            chrome.terminate()
            chrome.wait(timeout=10)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--pano", help="start here instead of where the app opens")
    ap.add_argument("--presets", nargs="+", default=PRESETS)
    ap.add_argument("--check", action="store_true", help="only report what is stored")
    ap.add_argument("--timeout", type=float, default=240, help="seconds per preset")
    ap.add_argument("--url", default="http://localhost:5173")
    asyncio.run(run(ap.parse_args()))


if __name__ == "__main__":
    main()
