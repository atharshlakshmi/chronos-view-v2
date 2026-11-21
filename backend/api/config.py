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


def load_settings() -> Settings:
    data_dir = Path(os.getenv("CHRONOS_DATA_DIR", "./data"))
    if not data_dir.is_absolute():
        data_dir = REPO_ROOT / data_dir
    origins = os.getenv("CORS_ORIGINS", "http://localhost:5173")
    return Settings(
        data_dir=data_dir,
        device_pref=os.getenv("CHRONOS_DEVICE", "mps").strip().lower(),
        cors_origins=[o.strip() for o in origins.split(",") if o.strip()],
    )
