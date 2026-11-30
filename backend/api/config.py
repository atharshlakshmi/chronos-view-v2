"""Backend settings, read from the repo-root .env (never sent to the browser)."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

REPO_ROOT = Path(__file__).resolve().parents[2]
load_dotenv(REPO_ROOT / ".env")

# Must be set before torch initialises MPS; harmless elsewhere.
os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    device_pref: str
    cors_origins: list[str]
    depth_model: str = "depth-anything/Depth-Anything-V2-Metric-Outdoor-Base-hf"
    sky_model: str = "nvidia/segformer-b2-finetuned-ade-512-512"
    style_model: str = "stable-diffusion-v1-5/stable-diffusion-v1-5"
    style_controlnet: str = "lllyasviel/control_v11f1p_sd15_depth"
    style_edges_controlnet: str = "lllyasviel/control_v11p_sd15_canny"
    looks_model: str = "klein-4b"  # Stage 5b hosted looks (pipeline/hosted.py MODELS)


def load_settings() -> Settings:
    data_dir = Path(os.getenv("CHRONOS_DATA_DIR", "./data"))
    if not data_dir.is_absolute():
        data_dir = REPO_ROOT / data_dir
    origins = os.getenv("CORS_ORIGINS", "http://localhost:5173")
    return Settings(
        data_dir=data_dir,
        device_pref=os.getenv("CHRONOS_DEVICE", "mps").strip().lower(),
        cors_origins=[o.strip() for o in origins.split(",") if o.strip()],
        depth_model=os.getenv("CHRONOS_DEPTH_MODEL") or Settings.depth_model,
        sky_model=os.getenv("CHRONOS_SKY_MODEL") or Settings.sky_model,
        style_model=os.getenv("CHRONOS_STYLE_MODEL") or Settings.style_model,
        style_controlnet=os.getenv("CHRONOS_STYLE_CONTROLNET") or Settings.style_controlnet,
        style_edges_controlnet=os.getenv("CHRONOS_STYLE_EDGES_CONTROLNET")
        or Settings.style_edges_controlnet,
        looks_model=os.getenv("CHRONOS_LOOKS_MODEL") or Settings.looks_model,
    )
