"""Headless visual check (Stage 5c tooling, not an app dependency): drive the system Chrome over
the DevTools protocol, open a pano, pick a look and save screenshots.

    .venv/bin/python scripts/visual_check.py PANO --preset snow --views 0:-15:90,180:-30:60 \
        --out /tmp/check [--effects-off] [--walk] [--debug]

Needs the dev server (npm run dev) and Google Chrome; uses `websockets` from the backend venv.
Picking a preset that isn't stored makes the app ask the backend for one (quota): stop the
backend first to see only the instant grade. Never clicks "Make it here".
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

import websockets

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
# The Looks card's preset menu (12-07): pick a value as a user would.
PICK = "(s => {{ s.value = '{}'; s.dispatchEvent(new Event('change')); }})(document.querySelector('.looks__pick'))"
PORT = 9333


def launch(profile: str) -> subprocess.Popen[bytes]:
    proc = subprocess.Popen(
        [CHROME, "--headless=new", f"--remote-debugging-port={PORT}", f"--user-data-dir={profile}",
         "--window-size=1440,860", "--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist", "about:blank"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    for _ in range(50):
        try:
            urllib.request.urlopen(f"http://localhost:{PORT}/json/version", timeout=1)
            return proc
        except OSError:
            time.sleep(0.2)
    raise RuntimeError("Chrome did not start")


class Page:
    def __init__(self, ws: websockets.ClientConnection) -> None:
        self.ws, self.n, self.logs = ws, 0, []  # type: ignore[var-annotated]

    async def call(self, method: str, **params: object) -> dict:
        self.n += 1
        my = self.n
        await self.ws.send(json.dumps({"id": my, "method": method, "params": params}))
        while True:
            m = json.loads(await self.ws.recv())
            if m.get("id") == my:
                return m.get("result", m.get("error", {}))
            if m.get("method") == "Runtime.consoleAPICalled":
                self.logs.append(" ".join(str(a.get("value", a.get("description", ""))) for a in m["params"]["args"]))
            elif m.get("method") == "Runtime.exceptionThrown":
                self.logs.append("EXCEPTION " + json.dumps(m["params"]["exceptionDetails"])[:600])

    async def js(self, expr: str) -> object:
        r = await self.call("Runtime.evaluate", expression=expr, awaitPromise=True, returnByValue=True)
        return r.get("result", {}).get("value")

    async def wait(self, seconds: float) -> None:
        end = time.time() + seconds
        while time.time() < end:
            await self.js("1")
            await asyncio.sleep(0.4)

    async def shot(self, path: Path) -> None:
        r = await self.call("Page.captureScreenshot", format="jpeg", quality=88)
        path.write_bytes(base64.b64decode(r["data"]))
        print("saved", path)

    async def key(self, key: str, up: bool = True) -> None:
        code = {"ArrowUp": 38}.get(key, 0)
        await self.call("Input.dispatchKeyEvent", type="keyDown", key=key, code=key, windowsVirtualKeyCode=code)
        if up:
            await self.call("Input.dispatchKeyEvent", type="keyUp", key=key, code=key, windowsVirtualKeyCode=code)


async def run(a: argparse.Namespace) -> None:
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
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
                for i, v in enumerate(a.views.split(",")):
                    yaw, pitch, fov = v.split(":")
                    q = "?debug" if a.debug else ""
                    await p.call("Page.navigate", url=f"{a.url}/{q}#src=mapillary&pano={a.pano}&yaw={yaw}&pitch={pitch}&fov={fov}")
                    await p.wait(a.load_wait)
                    if a.preset:
                        await p.key("l")
                        await p.wait(0.8)
                        await p.js(PICK.format(""))
                        await p.wait(0.5)
                        await p.js(PICK.format(a.preset))
                        await p.wait(a.look_wait)
                        print("status:", await p.js("document.querySelector('.looks__status')?.textContent"))
                        if a.effects_off:
                            await p.js("document.querySelector('.looks__effects').click()")
                        await p.key("l")  # close the card
                        await p.wait(2)
                    await p.shot(out / f"view{i}.jpg")
                    if a.walk:
                        await p.key("ArrowUp", up=False)
                        await asyncio.sleep(0.6)
                        await p.shot(out / f"view{i}_walk.jpg")
                        await p.call("Input.dispatchKeyEvent", type="keyUp", key="ArrowUp", code="ArrowUp", windowsVirtualKeyCode=38)
                        await p.wait(2)
                bad = [x for x in p.logs if any(k in x.lower() for k in ("error", "exception", "shader"))]
                print("\n".join(bad) if bad else "no errors in the console")
        finally:
            chrome.terminate()
            chrome.wait(timeout=10)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("pano")
    ap.add_argument("--preset", choices=["snow", "rainy-night", "cyberpunk", "sunlight", "autumn", "film-noir",
                                         "watercolour", "oil-painting", "ukiyo-e", "pixel-art"])
    ap.add_argument("--views", default="0:-15:90", help="yaw:pitch:fov,...")
    ap.add_argument("--out", default="data/eval/visual")
    ap.add_argument("--url", default="http://localhost:5173")
    ap.add_argument("--effects-off", action="store_true")
    ap.add_argument("--walk", action="store_true", help="also a mid-step screenshot")
    ap.add_argument("--debug", action="store_true", help="open with ?debug (frame-time overlay)")
    ap.add_argument("--load-wait", type=float, default=12)
    ap.add_argument("--look-wait", type=float, default=5)
    asyncio.run(run(ap.parse_args()))


if __name__ == "__main__":
    main()
