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
import { depthAt, type DepthMap } from './depthMap';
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

/**
 * Re-project B to A's viewpoint while sampling the band: each world direction from A hits
 * the scene at A's depth, and B is sampled towards that point from its own position.
 */
export interface Reprojection {
  depthA: DepthMap;
  rotA: Mat3;
  /** B's position relative to A (metres, viewer world frame). */
  posB: Vec3;
  /**
   * Multiplier on A's depth. Scaling depth by s is the same as scaling the A→B offset by
   * 1/s, so this absorbs both depth-scale and cross-year position errors.
   */
  scale: number;
}

/** Depths at or beyond this are sky / far, and stay put when scaled. */
const FAR_M = 600;

/** Depth scales tried for a pair (log-spaced). */
export const DEPTH_SCALES = [0.5, 0.7, 1, 1.4, 2, 2.8, 4];

/** Luminance on a world-aligned (yaw × elevation) grid; rows from high to low elevation. */
export function worldBand(
  px: EquirectPixels,
  rot: Mat3,
  o: AlignOptions = DEFAULT_ALIGN,
  reproject?: Reprojection,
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
      let target: Vec3 = d;
      if (reproject) {
        const [ua, va] = equirectUvRot(d, reproject.rotA);
        const raw = depthAt(reproject.depthA, ua, va);
        const dist = raw >= FAR_M ? raw : raw * reproject.scale;
        const p = reproject.posB;
        target = [d[0] * dist - p[0], d[1] * dist - p[1], d[2] * dist - p[2]];
      }
      const [u, v] = equirectUvRot(target, rot);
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

/**
 * Like estimateYawOffset, but B is re-projected to A's viewpoint through A's depth, so the
 * estimate measures heading error only (without depth, a capture several metres away also
 * pulls the yaw towards whichever facade dominates the parallax). `rotBFor(δ)` is B's
 * rotation with an extra yaw δ; candidates are searched coarse (2 bins) then fine.
 */
export function estimateYawOffsetWithDepth(
  a: EquirectPixels,
  rotA: Mat3,
  depthA: DepthMap,
  b: EquirectPixels,
  rotBFor: (yawDeg: number) => Mat3,
  posB: Vec3,
  o: AlignOptions = DEFAULT_ALIGN,
  depthScale = 1,
): AlignResult {
  const cols = Math.round(360 / o.binDeg);
  const fa = gradientFeature(worldBand(a, rotA, o), cols, o);
  const reproject: Reprojection = { depthA, rotA, posB, scale: depthScale };
  const maxK = Math.round(o.searchDeg / o.binDeg);
  const cache = new Map<number, number>();
  const score = (k: number): number => {
    let s = cache.get(k);
    if (s === undefined) {
      const fb = gradientFeature(worldBand(b, rotBFor(k * o.binDeg), o, reproject), cols, o);
      s = scoreAt(fa, fb, cols, 0);
      cache.set(k, s);
    }
    return s;
  };
  let best = 0;
  for (let k = -maxK; k <= maxK; k += 2) if (score(k) > score(best)) best = k;
  for (const k of [best - 1, best + 1]) {
    if (Math.abs(k) <= maxK && score(k) > score(best)) best = k;
  }
  let frac = 0;
  if (Math.abs(best) < maxK) {
    const [l, m, r] = [score(best - 1), score(best), score(best + 1)];
    const den = l - 2 * m + r;
    if (Math.abs(den) > 1e-12) frac = Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / den));
  }
  const bestDeg = (best + frac) * o.binDeg;
  const atEdge = Math.abs(best) >= maxK;
  const applied = !atEdge && score(best) - score(0) >= o.minGain;
  return {
    offsetDeg: applied ? bestDeg : 0,
    bestDeg,
    score: score(best),
    scoreAtZero: score(0),
    applied,
  };
}

export interface DepthScaleResult {
  /** Best depth multiplier, or null when plain (unprojected) blending matches better. */
  scale: number | null;
  score: number;
  plainScore: number;
}

/**
 * Find the depth scale at which B, re-projected to A's viewpoint, matches A best; compare
 * against plain sampling (the infinite-depth limit). Monocular depth and cross-year SfM
 * positions are both too rough to trust as-is: on the 8-year Helsinki spot the 2021 capture
 * (8 m away) needed ~2–2.5× to line its facade up.
 */
export function estimateDepthScale(
  a: EquirectPixels,
  rotA: Mat3,
  depthA: DepthMap,
  b: EquirectPixels,
  rotB: Mat3,
  posB: Vec3,
  o: AlignOptions = DEFAULT_ALIGN,
  scales: readonly number[] = DEPTH_SCALES,
): DepthScaleResult {
  const cols = Math.round(360 / o.binDeg);
  const fa = gradientFeature(worldBand(a, rotA, o), cols, o);
  const at = (scale: number | null): number => {
    const rep = scale === null ? undefined : { depthA, rotA, posB, scale };
    return scoreAt(fa, gradientFeature(worldBand(b, rotB, o, rep), cols, o), cols, 0);
  };
  const plainScore = at(null);
  let best = { scale: scales[0]!, score: at(scales[0]!) };
  for (const s of scales.slice(1)) {
    const score = at(s);
    if (score > best.score) best = { scale: s, score };
  }
  // Refine between the neighbouring candidates.
  for (const f of [0.85, 1.18]) {
    const s = best.scale * f;
    const score = at(s);
    if (score > best.score) best = { scale: s, score };
  }
  const useDepth = best.score >= plainScore + o.minGain;
  return { scale: useDepth ? best.scale : null, score: best.score, plainScore };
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
