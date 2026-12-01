"""Snow on the photo (pipeline/snow.py): the city stays the photo, snow comes from the look."""

from __future__ import annotations

import numpy as np

from backend.pipeline.snow import snow_on_photo


def _scene() -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """A 2048×1024 'photo': textured facade on top, dark street below, blue sky band."""
    rng = np.random.default_rng(0)
    h, w = 1024, 2048
    photo = np.zeros((h, w, 3), np.uint8)
    photo[:200] = (90, 140, 220)  # sky
    photo[200:600] = (150, 110, 80)  # facade
    photo[200:600][::8] = (40, 30, 25)  # window lines: fine detail the look can't hold
    photo[600:] = (70, 70, 72)  # street
    photo[600:] = np.clip(photo[600:] + rng.integers(-20, 20, photo[600:].shape), 0, 255).astype(np.uint8)
    # The look at the model's size: facade a bit greyer, street and sky snow-white/grey.
    look = np.zeros((512, 1024, 3), np.uint8)
    look[:100] = (200, 202, 206)
    look[100:300] = (140, 112, 92)
    look[300:] = (235, 238, 242)
    depth = np.full((h, w), 20.0, np.float32)
    depth[:200] = 650.0
    return photo, look, depth


def test_facade_keeps_the_photo_and_snow_comes_from_the_look() -> None:
    photo, look, depth = _scene()
    out, stats = snow_on_photo(photo, look, depth)
    assert out.shape == photo.shape
    facade_in, facade_out = photo[300:500, 500:1500].astype(float), out[300:500, 500:1500].astype(float)
    # Every window line is still there: the facade's fine structure is the photo's.
    corr = np.corrcoef(facade_in.mean(axis=2).ravel(), facade_out.mean(axis=2).ravel())[0, 1]
    assert corr > 0.95
    street = out[800:1000].astype(float)
    assert street.mean() > 200  # snow-white where the look painted snow
    assert street.std() < photo[800:1000].astype(float).std()  # the look's snow, not the cobbles
    sky = out[20:150].astype(float).mean(axis=(0, 1))
    assert abs(sky[2] - sky[0]) < 20  # grey sky, not the photo's blue
    assert 0.3 < stats["snowCover"] < 0.9


def test_wide_photos_are_capped() -> None:
    photo = np.full((2880, 5760, 3), 100, np.uint8)
    look = np.full((512, 1024, 3), 100, np.uint8)
    out, stats = snow_on_photo(photo, look)
    assert out.shape[1] == 4096 and stats["finishWidth"] == 4096
