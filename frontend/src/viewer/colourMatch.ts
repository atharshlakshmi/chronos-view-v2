/**
 * Calm light between captures: when a walk step crosses to another capture (another day,
 * time of day or camera exposure), the incoming pano is first graded to look like what is
 * on screen, then eases back to its true colours. A grade is a per-channel gain and offset
 * in linear light (the shaders sample sRGB textures as linear), from mean/std transfer.
 * It never adds anything to the photo: once relaxed, the real image is shown.
 */
export type Vec3 = [number, number, number];

export interface ColourStats {
  mean: Vec3;
  std: Vec3;
}

export interface Grade {
  gain: Vec3;
  offset: Vec3;
}

export const IDENTITY: Grade = { gain: [1, 1, 1], offset: [0, 0, 0] };

/** How long a matched pano takes to ease back to its own colours. */
export const RELAX_MS = 2200;
const GAIN_RANGE: [number, number] = [0.55, 1.8];
const OFFSET_MAX = 0.12;
/** Rows used for the statistics: skip the zenith and the nadir (car, tripod, blur). */
const ROWS: [number, number] = [0.12, 0.85];
const SAMPLE_W = 64;
const SAMPLE_H = 32;

const toLinear = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  toLinear[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Per-channel mean and std (linear light) of RGBA pixels, rows ROWS of the image. */
export function statsOf(rgba: Uint8ClampedArray, width: number, height: number): ColourStats {
  const sum: Vec3 = [0, 0, 0];
  const sq: Vec3 = [0, 0, 0];
  let n = 0;
  const y0 = Math.floor(height * ROWS[0]);
  const y1 = Math.ceil(height * ROWS[1]);
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) {
        const v = toLinear[rgba[i + c]!]!;
        sum[c] = sum[c]! + v;
        sq[c] = sq[c]! + v * v;
      }
      n++;
    }
  }
  const mean = sum.map((s) => s / Math.max(1, n)) as Vec3;
  const std = sq.map((s, c) => Math.sqrt(Math.max(0, s / Math.max(1, n) - mean[c]! ** 2))) as Vec3;
  return { mean, std };
}

/**
 * Statistics of a bitmap. The browser downscales it off the main thread, so a walk step
 * doesn't pay for it (the incoming pano is invisible for the first part of a step anyway).
 */
export async function imageStats(bitmap: ImageBitmap): Promise<ColourStats | null> {
  try {
    const small = await createImageBitmap(bitmap, {
      resizeWidth: SAMPLE_W,
      resizeHeight: SAMPLE_H,
      resizeQuality: 'medium',
    });
    const canvas =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(SAMPLE_W, SAMPLE_H)
        : Object.assign(document.createElement('canvas'), { width: SAMPLE_W, height: SAMPLE_H });
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as
      CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!ctx) return null;
    ctx.drawImage(small, 0, 0);
    small.close();
    return statsOf(ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data, SAMPLE_W, SAMPLE_H);
  } catch {
    return null; // e.g. the bitmap was closed meanwhile
  }
}

/** What `stats` look like once `grade` is applied. */
export function applyGrade(stats: ColourStats, g: Grade): ColourStats {
  return {
    mean: stats.mean.map((m, c) => m * g.gain[c]! + g.offset[c]!) as Vec3,
    std: stats.std.map((s, c) => s * g.gain[c]!) as Vec3,
  };
}

/** The grade that makes an image with `src` statistics look like `target`. */
export function matchGrade(src: ColourStats, target: ColourStats): Grade {
  const gain = src.std.map((s, c) =>
    clamp(s > 1e-4 ? target.std[c]! / s : 1, GAIN_RANGE[0], GAIN_RANGE[1]),
  ) as Vec3;
  const offset = src.mean.map((m, c) =>
    clamp(target.mean[c]! - gain[c]! * m, -OFFSET_MAX, OFFSET_MAX),
  ) as Vec3;
  return { gain, offset };
}

/** Strength of a match `ms` after it was made: 1 → 0 over RELAX_MS, easing at both ends. */
export function relaxWeight(ms: number): number {
  const t = clamp(ms / RELAX_MS, 0, 1);
  return 1 - t * t * (3 - 2 * t);
}

/** `g` weighted towards the identity (k = 1: g itself, k = 0: no change). */
export function weighted(g: Grade, k: number): Grade {
  return {
    gain: g.gain.map((v) => 1 + (v - 1) * k) as Vec3,
    offset: g.offset.map((v) => v * k + 0) as Vec3, // + 0: no -0
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
