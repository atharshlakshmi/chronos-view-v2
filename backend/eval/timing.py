"""Step timings -> data/eval/timings.jsonl (used by the Stage 8 speed table).

    with timed("depth.total", sink, panoId=...):  ...
    @timed("depth.model_load", sink)
    def load(): ...

Each line: {ts, step, seconds, device, machine, ...extra}. `machine` is the chip name
(e.g. "Apple M3 Pro") so the M3 Pro and M5 numbers can be compared; no host names.
"""

from __future__ import annotations

import json
import platform
import subprocess
import threading
import time
from contextlib import ContextDecorator
from functools import cache
from pathlib import Path
from typing import Any


@cache
def machine_name() -> str:
    if platform.system() == "Darwin":
        try:
            out = subprocess.run(
                ["sysctl", "-n", "machdep.cpu.brand_string"],
                capture_output=True, text=True, timeout=2, check=False,
            ).stdout.strip()
            if out:
                return out
        except OSError:
            pass
    return f"{platform.system()} {platform.machine()}"


class TimingSink:
    def __init__(self, path: Path, device: str) -> None:
        self.path = path
        self.device = device
        self._lock = threading.Lock()

    def record(self, step: str, seconds: float, **extra: Any) -> dict[str, Any]:
        row = {
            "ts": round(time.time(), 3),
            "step": step,
            "seconds": round(seconds, 4),
            "device": self.device,
            "machine": machine_name(),
            **extra,
        }
        with self._lock:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with self.path.open("a") as f:
                f.write(json.dumps(row) + "\n")
        return row


class timed(ContextDecorator):  # noqa: N801 - reads like a function
    def __init__(self, step: str, sink: TimingSink | None, **extra: Any) -> None:
        self.step = step
        self.sink = sink
        self.extra = extra
        self.seconds = 0.0

    def __enter__(self) -> timed:
        self._t0 = time.perf_counter()
        return self

    def __exit__(self, exc_type: object, *_: object) -> None:
        self.seconds = time.perf_counter() - self._t0
        if self.sink is not None:
            self.sink.record(self.step, self.seconds, ok=exc_type is None, **self.extra)
