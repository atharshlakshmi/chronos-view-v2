"""FastAPI app. Run: uvicorn backend.api.main:app --reload --port 8000"""

from __future__ import annotations

import torch
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from backend.api.config import load_settings
from backend.pipeline.device import available_devices, select_device

settings = load_settings()
device = select_device(settings.device_pref)

app = FastAPI(title="Chronos-View backend", version="0.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health() -> dict[str, object]:
    return {
        "status": "ok",
        "device": device.type,
        "preferred_device": settings.device_pref,
        "available_devices": available_devices(),
        "torch": torch.__version__,
    }
