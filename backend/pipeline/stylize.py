"""Looks: reimagine a pano (preset or free-text prompt) while keeping its architecture.

Stable Diffusion 1.5 img2img guided by ControlNet Depth, run directly on the equirect. Every
convolution in the UNet, ControlNet and VAE wraps around horizontally (circular padding),
so the left and right edges are generated as neighbours and there is no seam behind the
camera. Attention is global, so it needs no change.

Sun-aware relighting (the plan's fallback to IC-Light, which is tuned for portraits): a
shading map max(0, n·s) from the depth map's normals and the sun direction is composited
into the init image (lit faces warmer and brighter, the rest cooler and darker, a glow in
the sky around the sun), then diffusion at moderate strength turns that into plausible
light. Sky (65000 in depth.png) gets no shading.

Sun directions are in the pano's image frame: azimuth = equirect longitude in degrees
(0 = image centre column, positive to the right), elevation = latitude. The frontend
converts from the world with the pano's rotation, so this module needs no orientation.
"""

from __future__ import annotations

import types
from collections.abc import Callable
from dataclasses import asdict, dataclass
from typing import Any, Protocol

import cv2
import numpy as np

from backend.pipeline.depth import SKY_M
from backend.pipeline.equirect import equirect_directions

STYLIZE_VERSION = "looks-v1"
DEFAULT_BASE_MODEL = "stable-diffusion-v1-5/stable-diffusion-v1-5"
DEFAULT_CONTROLNET = "lllyasviel/control_v11f1p_sd15_depth"

SIZES: dict[str, tuple[int, int]] = {"preview": (1024, 512), "standard": (1536, 768)}
DEFAULT_SIZE = "standard"
MAX_PROMPT = 300

NEGATIVE = (
    "blurry, lowres, distorted, deformed buildings, warped perspective, extra windows, "
    "text, watermark, logo, signature, frame, border, cropped"
)


@dataclass(frozen=True)
class Preset:
    id: str
    label: str
    prompt: str
    strength: float = 0.6
    control_scale: float = 0.9
    guidance: float = 7.0


PRESETS: dict[str, Preset] = {
    p.id: p
    for p in (
        Preset(
            "sunlight",
            "Sunlight",
            "the same city street on a clear day, warm direct sunlight, crisp shadows, "
            "photorealistic, high detail",
            strength=0.42,
            control_scale=1.0,
        ),
        Preset(
            "snow",
            "Snow",
            "the same city street in winter, deep fresh snow on the ground and roofs, "
            "snowfall, overcast soft light, photorealistic",
        ),
        Preset(
            "rainy-night",
            "Rainy night",
            "the same city street at night in the rain, wet reflective pavement, glowing "
            "street lights and windows, puddles, photorealistic",
            strength=0.65,
        ),
        Preset(
            "autumn",
            "Autumn",
            "the same city street in autumn, golden and red leaves on the trees and the "
            "ground, warm low sun, photorealistic",
            strength=0.55,
        ),
        Preset(
            "watercolour",
            "Watercolour",
            "a loose watercolour painting of a city street, soft washes, paper texture, "
            "ink outlines",
            strength=0.62,
        ),
        Preset(
            "ukiyo-e",
            "Ukiyo-e",
            "ukiyo-e woodblock print of a city street, flat colours, bold outlines, "
            "Hokusai style",
            strength=0.68,
        ),
        Preset(
            "pixel-art",
            "Pixel art",
            "pixel art of a city street, 16-bit video game style, limited palette, crisp pixels",
            strength=0.7,
        ),
        Preset(
            "film-noir",
            "Film noir",
            "film noir photograph of a city street at night, black and white, high contrast, "
            "dramatic shadows, fog, 1940s",
            strength=0.55,
        ),
        Preset(
            "oil-painting",
            "Oil painting",
            "impressionist oil painting of a city street, thick brush strokes, rich colour, "
            "canvas texture",
            strength=0.62,
        ),
        Preset(
            "cyberpunk",
            "Cyberpunk night",
            "the same city street as a cyberpunk city at night, neon signs, magenta and cyan "
            "light, haze, rain, cinematic",
            strength=0.68,
        ),
    )
}


# Tour consistency layers: "warp" = warp-and-refine from the previous stop's look;
# "warp+colour" adds a LAB colour lock to the first stop's look.
CONSISTENCY = ("warp", "warp+colour")
# img2img strength for areas the previous stop's look already covers (warp-and-refine).
KNOWN_STRENGTH = 0.38


class BadParams(ValueError):
    pass


@dataclass(frozen=True)
class Sun:
    azimuth: float  # image-frame longitude, degrees
    elevation: float  # degrees above the image horizon


@dataclass(frozen=True)
class LookParams:
    """Everything that changes the output (part of the cache key)."""

    preset: str | None = None
    prompt: str = ""
    seed: int = 7
    strength: float | None = None  # None: the preset's (0.6 for custom prompts)
    sun: Sun | None = None
    steps: int = 25
    size: str = DEFAULT_SIZE
    # Tours (Stage 6): how the look was tied to its neighbour, and that neighbour's look key.
    consistency: str | None = None
    anchor: str | None = None

    @staticmethod
    def from_dict(d: dict[str, Any]) -> LookParams:
        if not isinstance(d, dict):
            raise BadParams("params must be an object")
        preset = d.get("preset") or None
        prompt = str(d.get("prompt") or "").strip()
        if preset is not None and preset not in PRESETS:
            raise BadParams(f"Unknown preset {preset!r}")
        if preset is None and not prompt:
            raise BadParams("Give a preset or a prompt")
        if len(prompt) > MAX_PROMPT:
            raise BadParams(f"Prompt longer than {MAX_PROMPT} characters")
        try:
            seed = int(d.get("seed", 7))
            strength = d.get("strength")
            strength = None if strength is None else round(float(strength), 2)
            steps = int(d.get("steps", 25))
        except (TypeError, ValueError) as err:
            raise BadParams(str(err)) from err
        if strength is not None and not 0.1 <= strength <= 0.95:
            raise BadParams("strength must be within 0.1–0.95")
        if not 4 <= steps <= 60:
            raise BadParams("steps must be within 4–60")
        size = str(d.get("size") or DEFAULT_SIZE)
        if size not in SIZES:
            raise BadParams(f"size must be one of {sorted(SIZES)}")
        sun = d.get("sun")
        if sun is not None:
            try:
                # Whole degrees: the frontend matches cached looks by exact params.
                az = round(float(sun["azimuth"])) % 360
                el = round(float(sun["elevation"]))
            except (KeyError, TypeError, ValueError) as err:
                raise BadParams("sun needs azimuth and elevation in degrees") from err
            if not -90 <= el <= 90:
                raise BadParams("sun elevation must be within ±90°")
            az = az - 360 if az > 180 else az
            sun = Sun(float(az), float(el))
        consistency = d.get("consistency") or None
        if consistency is not None and consistency not in CONSISTENCY:
            raise BadParams(f"consistency must be one of {CONSISTENCY}")
        anchor = d.get("anchor") or None
        if anchor is not None and not (isinstance(anchor, str) and anchor.isalnum()):
            raise BadParams("anchor must be a look key")
        return LookParams(preset, prompt, seed, strength, sun, steps, size, consistency, anchor)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @property
    def resolved(self) -> tuple[str, float, float, float]:
        """(prompt, strength, control scale, guidance) after applying the preset."""
        p = PRESETS.get(self.preset or "")
        prompt = self.prompt or (p.prompt if p else "")
        if p and self.prompt:
            prompt = f"{self.prompt}, {p.prompt}"
        strength = self.strength if self.strength is not None else (p.strength if p else 0.6)
        return prompt, strength, p.control_scale if p else 0.9, p.guidance if p else 7.0


# ---------------------------------------------------------------- geometry helpers


def sun_vector(sun: Sun) -> np.ndarray:
    """Unit vector in the pano camera frame (x right, y down, z forward)."""
    lon, lat = np.radians(sun.azimuth), np.radians(sun.elevation)
    return np.array([np.cos(lat) * np.sin(lon), -np.sin(lat), np.cos(lat) * np.cos(lon)])


def _resize_depth(depth_m: np.ndarray, width: int, height: int) -> np.ndarray:
    if depth_m.shape == (height, width):
        return depth_m.astype(np.float32)
    return cv2.resize(depth_m.astype(np.float32), (width, height), interpolation=cv2.INTER_NEAREST)


def control_image(depth_m: np.ndarray, width: int, height: int) -> np.ndarray:
    """ControlNet Depth input: inverse depth (near = bright) as RGB uint8, sky black."""
    d = _resize_depth(depth_m, width, height)
    sky = d >= SKY_M * 0.99
    disp = 1.0 / np.maximum(d, 0.3)
    if (~sky).any():
        lo, hi = np.percentile(disp[~sky], [2, 98])
    else:
        lo, hi = 0.0, 1.0
    v = np.clip((disp - lo) / max(hi - lo, 1e-6), 0, 1) * 0.92 + 0.08
    v[sky] = 0.0
    g = (v * 255).astype(np.uint8)
    return np.repeat(g[..., None], 3, axis=2)


def normals_from_depth(depth_m: np.ndarray) -> np.ndarray:
    """Unit surface normals (H, W, 3) in the camera frame, facing the camera."""
    h, w = depth_m.shape
    # Smooth in log space so normals follow surfaces, not pixel noise.
    log_d = cv2.GaussianBlur(np.log(np.maximum(depth_m, 0.3)).astype(np.float32), (0, 0), 1.5)
    pts = np.exp(log_d)[..., None] * equirect_directions(w, h)
    du = np.roll(pts, -1, axis=1) - np.roll(pts, 1, axis=1)  # wraps around: no seam
    dv = np.empty_like(pts)
    dv[1:-1] = pts[2:] - pts[:-2]
    dv[0], dv[-1] = dv[1], dv[-2]
    n = np.cross(dv, du)
    n /= np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-9)
    facing = np.sum(n * pts, axis=-1, keepdims=True) > 0
    return np.where(facing, -n, n).astype(np.float32)


def shading_map(depth_m: np.ndarray, sun: Sun) -> tuple[np.ndarray, np.ndarray]:
    """(shade in [0, 1], sky mask): max(0, n·s) per pixel; 0 below the horizon."""
    sky = depth_m >= SKY_M * 0.99
    n = normals_from_depth(depth_m)
    s = sun_vector(sun)
    shade = np.clip(n @ s, 0, 1).astype(np.float32)
    if sun.elevation < 0:
        shade *= max(0.0, 1 + sun.elevation / 6)  # fade out through civil twilight
    shade[sky] = 0.0
    return shade, sky


def relight_init(rgb: np.ndarray, depth_m: np.ndarray, sun: Sun) -> np.ndarray:
    """Composite the sun's shading into the photo (the init image for diffusion)."""
    h, w = rgb.shape[:2]
    d = _resize_depth(depth_m, w, h)
    shade, sky = shading_map(d, sun)
    shade = cv2.GaussianBlur(shade, (0, 0), 1.0)
    img = rgb.astype(np.float32) / 255
    warm = np.array([1.08, 1.0, 0.86], np.float32)
    cool = np.array([0.86, 0.93, 1.08], np.float32)
    s = shade[..., None]
    gain = (0.5 + 0.85 * s) * (warm * s + cool * (1 - s))
    out = np.where(sky[..., None], img, img * gain)
    # Sky: a soft glow around the sun, stronger when it is low.
    dirs = equirect_directions(w, h)
    cos_a = np.clip(dirs @ sun_vector(sun), -1, 1)
    glow = np.exp(-((np.degrees(np.arccos(cos_a)) / 18) ** 2))[..., None].astype(np.float32)
    low = 0.25 + 0.35 * max(0.0, 1 - abs(sun.elevation) / 40)
    out = np.where(sky[..., None], out + (np.array([1.0, 0.92, 0.75]) - out) * glow * low, out)
    return (np.clip(out, 0, 1) * 255).astype(np.uint8)


# ---------------------------------------------------------------- seamless convolutions


def _wrapped_conv_forward(self: Any, x: Any) -> Any:
    import torch.nn.functional as F

    ph, pw = self._chronos_pad
    x = F.pad(x, (pw, pw, 0, 0), mode="circular")
    if ph:
        x = F.pad(x, (0, 0, ph, ph), mode="constant")
    return F.conv2d(x, self.weight, self.bias, self.stride, 0, self.dilation, self.groups)


def wrap_horizontally(module: Any) -> int:
    """Make every padded Conv2d in `module` wrap around left/right (zeros top/bottom).

    Returns the number of layers changed. Idempotent."""
    import torch.nn as nn

    count = 0
    for m in module.modules():
        if not isinstance(m, nn.Conv2d) or getattr(m, "_chronos_pad", None) is not None:
            continue
        pad = m.padding
        if isinstance(pad, str) or pad == (0, 0):
            continue
        m._chronos_pad = (int(pad[0]), int(pad[1]))
        m.forward = types.MethodType(_wrapped_conv_forward, m)
        count += 1
    return count


# ---------------------------------------------------------------- the model


class Cancelled(Exception):
    pass


Progress = Callable[[float, str], None]


class Stylizer(Protocol):
    """img2img with depth control; injectable for tests."""

    model_id: str

    def __call__(
        self,
        init_rgb: np.ndarray,
        control_rgb: np.ndarray,
        *,
        prompt: str,
        negative: str,
        strength: float,
        seed: int,
        steps: int,
        guidance: float,
        control_scale: float,
        progress: Progress,
        cancelled: Callable[[], bool],
        refine_mask: np.ndarray | None = None,
        known_strength: float | None = None,
    ) -> np.ndarray: ...


@dataclass
class LookResult:
    rgb: np.ndarray
    stats: dict[str, Any]


def stylize_pano(
    rgb: np.ndarray,
    depth_m: np.ndarray,
    params: LookParams,
    model: Stylizer,
    progress: Progress = lambda f, m: None,
    cancelled: Callable[[], bool] = lambda: False,
    warped: tuple[np.ndarray, np.ndarray] | None = None,
) -> LookResult:
    """`warped` = (neighbour's look seen from here, refine mask: 1 where it doesn't reach):
    warp-and-refine starts from it and changes covered areas only lightly."""
    w, h = SIZES[params.size]
    img = cv2.resize(rgb, (w, h), interpolation=cv2.INTER_AREA)
    init = relight_init(img, depth_m, params.sun) if params.sun else img
    control = control_image(depth_m, w, h)
    prompt, strength, control_scale, guidance = params.resolved
    refine = {}
    if warped is not None:
        look, mask = warped
        m = mask[..., None]
        init = (look.astype(np.float32) * (1 - m) + init.astype(np.float32) * m).astype(np.uint8)
        refine = {"refine_mask": mask, "known_strength": min(KNOWN_STRENGTH, strength)}
    out = model(
        init,
        control,
        prompt=prompt,
        negative=NEGATIVE,
        strength=strength,
        seed=params.seed,
        steps=params.steps,
        guidance=guidance,
        control_scale=control_scale,
        progress=progress,
        cancelled=cancelled,
        **refine,
    )
    seam = float(np.abs(out[:, 0].astype(np.int16) - out[:, -1].astype(np.int16)).mean())
    inner = float(np.abs(out[:, 0].astype(np.int16) - out[:, 1].astype(np.int16)).mean())
    return LookResult(
        out,
        {
            "width": w,
            "height": h,
            "prompt": prompt,
            "strength": strength,
            "controlScale": control_scale,
            "guidance": guidance,
            # Mean |left − right edge| vs |column 0 − column 1|: ~equal means no seam.
            "seamDiff": round(seam, 2),
            "adjacentDiff": round(inner, 2),
            **({"refinedFraction": round(float(warped[1].mean()), 3)} if warped else {}),
        },
    )


class DiffusersStylizer:
    """SD 1.5 + ControlNet Depth with our own denoising loop (seamless convs, per-step
    progress and cancel). fp16 UNet/ControlNet on MPS/CUDA, fp32 VAE (fp16 VAE decodes to
    black on MPS), attention slicing to fit the 1536×768 latent."""

    def __init__(
        self,
        device: "torch.device",  # noqa: F821
        base_model: str = DEFAULT_BASE_MODEL,
        controlnet: str = DEFAULT_CONTROLNET,
    ) -> None:
        import torch
        from diffusers import (
            AutoencoderKL,
            ControlNetModel,
            DPMSolverMultistepScheduler,
            UNet2DConditionModel,
        )
        from transformers import CLIPTextModel, CLIPTokenizer

        self._torch = torch
        self.device = device
        self.model_id = f"{base_model}+{controlnet}"
        half = device.type in ("mps", "cuda")
        self.dtype = torch.float16 if half else torch.float32
        variant = "fp16"
        kw = {"variant": variant, "use_safetensors": True}
        self.tokenizer = CLIPTokenizer.from_pretrained(base_model, subfolder="tokenizer")
        self.text_encoder = CLIPTextModel.from_pretrained(
            base_model, subfolder="text_encoder", torch_dtype=self.dtype, **kw
        ).to(device)
        self.unet = UNet2DConditionModel.from_pretrained(
            base_model, subfolder="unet", torch_dtype=self.dtype, **kw
        ).to(device)
        self.controlnet = ControlNetModel.from_pretrained(
            controlnet, torch_dtype=self.dtype, **kw
        ).to(device)
        self.vae = AutoencoderKL.from_pretrained(
            base_model, subfolder="vae", torch_dtype=torch.float32, **kw
        ).to(device)
        self.scheduler = DPMSolverMultistepScheduler.from_pretrained(
            base_model, subfolder="scheduler"
        )
        for m in (self.unet, self.controlnet, self.vae, self.text_encoder):
            m.eval().requires_grad_(False)
        for m in (self.unet, self.controlnet, self.vae):
            wrap_horizontally(m)
        if device.type == "mps":
            self.unet.set_attention_slice(2)
            self.controlnet.set_attention_slice(2)
        self.vae.enable_slicing()
        self.vae_scale = float(self.vae.config.scaling_factor)

    def _embed(self, texts: list[str]) -> "torch.Tensor":  # noqa: F821
        ids = self.tokenizer(
            texts,
            padding="max_length",
            max_length=self.tokenizer.model_max_length,
            truncation=True,
            return_tensors="pt",
        ).input_ids.to(self.device)
        return self.text_encoder(ids)[0]

    def __call__(
        self,
        init_rgb: np.ndarray,
        control_rgb: np.ndarray,
        *,
        prompt: str,
        negative: str,
        strength: float,
        seed: int,
        steps: int,
        guidance: float,
        control_scale: float,
        progress: Progress,
        cancelled: Callable[[], bool],
        refine_mask: np.ndarray | None = None,
        known_strength: float | None = None,
    ) -> np.ndarray:
        torch = self._torch
        dev, dt = self.device, self.dtype
        with torch.inference_mode():
            emb = self._embed([negative, prompt])
            img = torch.from_numpy(init_rgb).permute(2, 0, 1)[None].float().to(dev) / 127.5 - 1
            # Deterministic across devices: noise is drawn on the CPU.
            gen = torch.Generator("cpu").manual_seed(seed)
            x0 = self.vae.encode(img).latent_dist.mean * self.vae_scale
            cond = torch.from_numpy(control_rgb).permute(2, 0, 1)[None].to(dev, dt) / 255.0
            cond = torch.cat([cond, cond])

            self.scheduler.set_timesteps(steps, device=dev)
            all_t = self.scheduler.timesteps
            start = min(steps - 1, int(round(steps * (1 - strength))))
            timesteps = all_t[start:]
            noise = torch.randn(x0.shape, generator=gen, dtype=torch.float32).to(dev)
            latents = self.scheduler.add_noise(x0, noise, timesteps[:1])
            # Differential img2img: until step `release`, covered areas are reset to the init
            # noised to the current level, so they only change by `known_strength`.
            mask = release = None
            if refine_mask is not None and known_strength is not None:
                lh, lw = x0.shape[-2:]
                small = cv2.resize(refine_mask.astype(np.float32), (lw, lh), interpolation=cv2.INTER_AREA)
                mask = torch.from_numpy(small)[None, None].to(dev)
                release = min(steps, int(round(steps * (1 - known_strength))))
            n = len(timesteps)
            for i, t in enumerate(timesteps):
                if cancelled():
                    raise Cancelled()
                x = torch.cat([latents, latents]).to(dt)
                x = self.scheduler.scale_model_input(x, t)
                down, mid = self.controlnet(
                    x,
                    t,
                    encoder_hidden_states=emb,
                    controlnet_cond=cond,
                    conditioning_scale=control_scale,
                    return_dict=False,
                )
                eps = self.unet(
                    x,
                    t,
                    encoder_hidden_states=emb,
                    down_block_additional_residuals=down,
                    mid_block_additional_residual=mid,
                ).sample.float()
                uncond, text = eps.chunk(2)
                eps = uncond + guidance * (text - uncond)
                latents = self.scheduler.step(eps, t, latents.float()).prev_sample
                nxt = start + i + 1
                if mask is not None and release is not None and nxt < release:
                    known = self.scheduler.add_noise(x0, noise, all_t[nxt : nxt + 1])
                    latents = mask * latents + (1 - mask) * known
                progress((i + 1) / (n + 1), f"step {i + 1}/{n}")
            if cancelled():
                raise Cancelled()
            out = self.vae.decode(latents.float() / self.vae_scale).sample
            out = ((out[0].clamp(-1, 1) + 1) * 127.5).round().byte().permute(1, 2, 0)
            if dev.type == "mps":
                torch.mps.empty_cache()
            return out.cpu().numpy()
