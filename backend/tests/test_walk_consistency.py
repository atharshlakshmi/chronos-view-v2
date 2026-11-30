"""The walk-consistency measure: corner tracking finds a known shift and ignores flat areas."""

from __future__ import annotations

import numpy as np

from backend.eval.walk_consistency import track


def test_track_measures_a_known_shift() -> None:
    rng = np.random.default_rng(1)
    base = rng.integers(0, 255, (128, 256), dtype=np.uint8)
    base = np.kron(base, np.ones((4, 4), np.uint8))  # blocky texture with clear corners
    a = np.repeat(base[..., None], 3, axis=2)[:, :1024]
    b = np.roll(a, 6, axis=1)
    mask = np.zeros(a.shape[:2], bool)
    mask[50:450, 100:900] = True
    pts, shift = track(a, b, mask)
    assert len(shift) > 100
    assert abs(np.median(shift) - 6 * 360 / 1024) < 0.1
    assert np.all((pts[:, 0] >= 95) & (pts[:, 0] < 905))
    flat = np.full_like(a, 128)
    assert len(track(flat, flat, mask)[1]) == 0
