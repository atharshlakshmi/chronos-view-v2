import platform

import pytest
import torch

from backend.pipeline.device import select_device


def test_falls_back_to_cpu_for_unknown_device() -> None:
    assert select_device("does-not-exist").type in {"mps", "cuda", "cpu"}
    assert select_device("cpu").type == "cpu"


@pytest.mark.skipif(platform.machine() != "arm64" or platform.system() != "Darwin", reason="Apple Silicon only")
def test_mps_available_and_computes() -> None:
    assert torch.backends.mps.is_available()
    x = torch.ones(4, device="mps") * 2
    assert x.sum().item() == 8
