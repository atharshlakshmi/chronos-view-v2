/**
 * Year alignment: refine the yaw between two panos of the same spot beyond their SfM
 * rotations. Both are sampled along *world* directions in a band above the horizon
 * (facades, rooflines, skyline), turned into blurred gradient-magnitude images, and compared
 * by normalised cross-correlation over yaw shifts.
 *
 * Tuned on the 8-year Market Square spot (see HANDOFF.md): 2D gradients beat 1D profiles
 * (transitivity error median 0.4–0.9° vs 3.4°), proxy re-projection made it worse, and
 * SfM is usually within a few degrees, hence the narrow search and the "beats zero" gate.
 */
import { equirectUvRot, type Mat3, type Vec3 } from '../viewer/viewMath';

/** Luminance (0..1), row-major, row 0 = top of the equirect. */
export interface EquirectPixels {
  width: number;
  height: number;
  lum: Float32Array;
}

export interface AlignOptions {
  binDeg: number;
  bandDeg: [number, number];
  searchDeg: number;
  blurDeg: number;
  /** Required NCC gain over the unshifted (SfM-only) alignment before we apply a shift. */
  minGain: number;
}

export const DEFAULT_ALIGN: AlignOptions = {
  binDeg: 0.5,
  bandDeg: [0, 35],
  searchDeg: 10,
  blurDeg: 1,
  minGain: 0.01,
};

export interface AlignResult {
  /** Yaw to add to B (sample B at world yaw ψ + offset); 0 when not applied. */
  offsetDeg: number;
  /** Raw best shift, even if not applied. */
  bestDeg: number;
  score: number;
  scoreAtZero: number;
  applied: boolean;
}

function sampleBilinear(px: EquirectPixels, u: number, v: number): number {
  const { width: w, height: h, lum } = px;
  const x = u * w - 0.5;
  const y = Math.min(h - 1.001, Math.max(0, v * h - 0.5));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const xa = ((x0 % w) + w) % w;
  const xb = (xa + 1) % w;
  const r0 = y0 * w;
  const r1 = r0 + w;
  return (
    (lum[r0 + xa]! * (1 - fx) + lum[r0 + xb]! * fx) * (1 - fy) +
    (lum[r1 + xa]! * (1 - fx) + lum[r1 + xb]! * fx) * fy
  );
}

/** Luminance on a world-aligned (yaw × elevation) grid; rows from high to low elevation. */
export function worldBand(
  px: EquirectPixels,
  rot: Mat3,
  o: AlignOptions = DEFAULT_ALIGN,
): Float32Array {
  const cols = Math.round(360 / o.binDeg);
  const rows = Math.round((o.bandDeg[1] - o.bandDeg[0]) / o.binDeg);
  const out = new Float32Array(rows * cols);
  const d: Vec3 = [0, 0, 0];
  for (let r = 0; r < rows; r++) {
    const el = ((o.bandDeg[1] - (r + 0.5) * o.binDeg) * Math.PI) / 180;
    const ce = Math.cos(el);
    for (let c = 0; c < cols; c++) {
      const yaw = (c * o.binDeg * Math.PI) / 180;
      d[0] = Math.sin(yaw) * ce;
      d[1] = Math.sin(el);
      d[2] = -Math.cos(yaw) * ce;
      const [u, v] = equirectUvRot(d, rot);
      out[r * cols + c] = sampleBilinear(px, u, v);
    }
  }
  return out;
}

function blur(src: Float32Array, rows: number, cols: number, sigmaBins: number): Float32Array {
  if (sigmaBins <= 0) return src;
  const rad = Math.ceil(3 * sigmaBins);
  const k = Array.from({ length: 2 * rad + 1 }, (_, i) =>
    Math.exp(-0.5 * ((i - rad) / sigmaBins) ** 2),
  );
  const ks = k.reduce((a, b) => a + b, 0);
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let s = 0;
      for (let i = -rad; i <= rad; i++) s += k[i + rad]! * src[r * cols + ((c + i + cols) % cols)]!;
      tmp[r * cols + c] = s / ks;
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let s = 0;
      for (let i = -rad; i <= rad; i++) {
        const rr = Math.min(rows - 1, Math.max(0, r + i));
        s += k[i + rad]! * tmp[rr * cols + c]!;
      }
      out[r * cols + c] = s / ks;
    }
  }
  return out;
}

/** Blurred gradient magnitude, zero-mean and unit-RMS. */
export function gradientFeature(
  band: Float32Array,
  cols: number,
  o: AlignOptions = DEFAULT_ALIGN,
): Float32Array {
  const rows = band.length / cols;
  const g = new Float32Array(band.length);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const gx = band[r * cols + ((c + 1) % cols)]! - band[r * cols + ((c - 1 + cols) % cols)]!;
      const gy = r + 1 < rows ? band[i + cols]! - band[i]! : 0;
      g[i] = Math.hypot(gx, gy);
    }
  }
  const f = blur(g, rows, cols, o.blurDeg / o.binDeg);
  let mean = 0;
  for (const v of f) mean += v;
  mean /= f.length;
  let ss = 0;
  for (let i = 0; i < f.length; i++) {
    f[i] = f[i]! - mean;
    ss += f[i]! * f[i]!;
  }
  const rms = Math.sqrt(ss / f.length) || 1;
  for (let i = 0; i < f.length; i++) f[i] = f[i]! / rms;
  return f;
}

/** mean(fa(ψ) · fb(ψ + k bins)) */
function scoreAt(fa: Float32Array, fb: Float32Array, cols: number, k: number): number {
  const rows = fa.length / cols;
  let s = 0;
  for (let r = 0; r < rows; r++) {
    const o = r * cols;
    for (let c = 0; c < cols; c++) s += fa[o + c]! * fb[o + ((c + k + cols * 2) % cols)]!;
  }
  return s / fa.length;
}

export function estimateYawOffset(
  a: EquirectPixels,
  rotA: Mat3,
  b: EquirectPixels,
  rotB: Mat3,
  o: AlignOptions = DEFAULT_ALIGN,
): AlignResult {
  const cols = Math.round(360 / o.binDeg);
  const fa = gradientFeature(worldBand(a, rotA, o), cols, o);
  const fb = gradientFeature(worldBand(b, rotB, o), cols, o);
  const maxK = Math.round(o.searchDeg / o.binDeg);
  const scores: number[] = [];
  for (let k = -maxK; k <= maxK; k++) scores.push(scoreAt(fa, fb, cols, k));
  let i = 0;
  for (let j = 1; j < scores.length; j++) if (scores[j]! > scores[i]!) i = j;
  let frac = 0;
  if (i > 0 && i < scores.length - 1) {
    const [l, m, r] = [scores[i - 1]!, scores[i]!, scores[i + 1]!];
    const den = l - 2 * m + r;
    if (Math.abs(den) > 1e-12) frac = (0.5 * (l - r)) / den;
  }
  const bestDeg = (i - maxK + frac) * o.binDeg;
  const score = scores[i]!;
  const scoreAtZero = scores[maxK]!;
  // Reject peaks at the search edge (the true optimum may be outside) and marginal gains.
  const atEdge = i === 0 || i === scores.length - 1;
  const applied = !atEdge && score - scoreAtZero >= o.minGain;
  return { offsetDeg: applied ? bestDeg : 0, bestDeg, score, scoreAtZero, applied };
}

/** Decode an equirect blob to a small luminance image for alignment (browser only). */
export async function luminanceFromBlob(blob: Blob, width = 1024): Promise<EquirectPixels> {
  const height = width / 2;
  const bmp = await createImageBitmap(blob, {
    resizeWidth: width,
    resizeHeight: height,
    resizeQuality: 'medium',
  });
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D canvas unavailable');
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const { data } = ctx.getImageData(0, 0, width, height);
  const lum = new Float32Array(width * height);
  for (let i = 0; i < lum.length; i++) {
    lum[i] = (0.2126 * data[i * 4]! + 0.7152 * data[i * 4 + 1]! + 0.0722 * data[i * 4 + 2]!) / 255;
  }
  return { width, height, lum };
}
