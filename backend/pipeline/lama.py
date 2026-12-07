"""LaMa: fills a hole with texture that continues the street around it (Stage 4c E, 12-07).

"Resolution-robust Large Mask Inpainting with Fourier Convolutions" (Suvorov et al., 2021,
github.com/advimman/lama, Apache-2.0), the big-lama weights as TorchScript from Hugging Face
(JosephCatrambone/big-lama-torchscript, Apache-2.0). Used where no neighbour saw the street
under the rider (pipeline/nadir.py `_fill`); OpenCV's Telea fill stays as the fallback when
the model can't be loaded. ~0.6 s for a 768 px view on MPS, ~5 s on CPU.
"""

from __future__ import annotations

import logging
import threading
from typing import Callable

import numpy as np
import torch

LAMA_REPO = "JosephCatrambone/big-lama-torchscript"
LAMA_FILE = "lama.pt"
LAMA_VERSION = f"{LAMA_REPO}/{LAMA_FILE}"

Inpainter = Callable[[np.ndarray, np.ndarray], np.ndarray]
"""(RGB uint8 HxWx3, hole bool HxW) -> RGB uint8 HxWx3 with the hole filled."""

log = logging.getLogger(__name__)


class Lama:
    def __init__(self, device: torch.device) -> None:
        from huggingface_hub import hf_hub_download

        path = hf_hub_download(LAMA_REPO, LAMA_FILE)
        self.device = device
        self.model = torch.jit.load(path, map_location=device).eval()
        self._lock = threading.Lock()

    def __call__(self, rgb: np.ndarray, hole: np.ndarray) -> np.ndarray:
        h, w = hole.shape
        # The model halves the size three times: pad to a multiple of 8 (edge colours).
        ph, pw = -h % 8, -w % 8
        img = np.pad(rgb, ((0, ph), (0, pw), (0, 0)), mode="edge")
        m = np.pad(hole, ((0, ph), (0, pw)))
        t = torch.from_numpy(img).permute(2, 0, 1)[None].float().div(255).to(self.device)
        mk = torch.from_numpy(m.astype(np.float32))[None, None].to(self.device)
        with self._lock, torch.inference_mode():
            out = self.model(t, mk)[0].permute(1, 2, 0).float().cpu().numpy()
        out = np.clip(out[:h, :w] * 255.0, 0, 255).astype(np.uint8)
        return np.where(hole[..., None], out, rgb)


def load(device: torch.device) -> Inpainter | None:
    """The model on `device` (CPU if that fails), or None: callers fall back to Telea."""
    for dev in dict.fromkeys([device, torch.device("cpu")]):
        try:
            return Lama(dev)
        except Exception as err:  # noqa: BLE001 (download, TorchScript or device errors: fail soft)
            log.warning("LaMa unavailable on %s: %s", dev, err)
    return None
