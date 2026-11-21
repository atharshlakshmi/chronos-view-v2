"""Torch device selection: preferred device if available, else mps → cuda → cpu."""

from __future__ import annotations

import torch


def available_devices() -> list[str]:
    devices = []
    if torch.backends.mps.is_available():
        devices.append("mps")
    if torch.cuda.is_available():
        devices.append("cuda")
    devices.append("cpu")
    return devices


def select_device(preferred: str = "mps") -> torch.device:
    available = available_devices()
    if preferred in available:
        return torch.device(preferred)
    return torch.device(available[0])
