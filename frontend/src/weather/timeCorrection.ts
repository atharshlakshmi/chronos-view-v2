/**
 * Fixing mislabelled capture times (see SPIKE_RESULTS.md): some cameras store local time
 * labelled as UTC. There are only two candidates (as recorded, or minus the local UTC
 * offset), so rather than hunting for the sun we test each candidate: is there a blown-out
 * sun core where it predicts the sun? (Blind detection failed on real panos: hazy blooms
 * merge with the sky, and bright clouds compete.)
 */
import { equirectUvRot, type Mat3, type Vec3 } from '../viewer/viewMath';

const DEG = Math.PI / 180;
/** Channel minimum that counts as "blown out" (the sun clips every channel). */
const SATURATED = 240;

export interface RgbaImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** Pixels whose every channel is at or above SATURATED (1) or not (0), row-major. */
export function clippedMask(img: RgbaImage): Uint8Array {
  const { data, width: w, height: h } = img;
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    mask[i] = Math.min(data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!) >= SATURATED ? 1 : 0;
  }
  return mask;
}

export interface SunEvidence {
  /** Clipped fraction of the best 1.5° disc near the prediction (0..1). */
  score: number;
  /** Where that disc is. */
  dir: Vec3;
}

function normalize(v: Vec3): Vec3 {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
}

/**
 * How much it looks like the sun is near `predicted`: the most clipped 1.5° disc within
 * `searchDeg` of it (SfM headings are good to a few degrees). A real sun core scores ~1.
 */
export function sunEvidence(
  mask: Uint8Array,
  w: number,
  h: number,
  rot: Mat3,
  predicted: Vec3,
  searchDeg = 6,
): SunEvidence {
  const up: Vec3 = Math.abs(predicted[1]) > 0.99 ? [1, 0, 0] : [0, 1, 0];
  const e1 = normalize([
    up[1] * predicted[2] - up[2] * predicted[1],
    up[2] * predicted[0] - up[0] * predicted[2],
    up[0] * predicted[1] - up[1] * predicted[0],
  ]);
  const e2: Vec3 = [
    predicted[1] * e1[2] - predicted[2] * e1[1],
    predicted[2] * e1[0] - predicted[0] * e1[2],
    predicted[0] * e1[1] - predicted[1] * e1[0],
  ];
  const offset = (c: Vec3, a: number, b: number): Vec3 => {
    const ta = Math.tan(a * DEG);
    const tb = Math.tan(b * DEG);
    return normalize([
      c[0] + ta * e1[0] + tb * e2[0],
      c[1] + ta * e1[1] + tb * e2[1],
      c[2] + ta * e1[2] + tb * e2[2],
    ]);
  };
  const clipped = (d: Vec3): number => {
    const [u, v] = equirectUvRot(d, rot);
    const x = Math.min(w - 1, Math.floor(u * w));
    const y = Math.min(h - 1, Math.max(0, Math.floor(v * h)));
    return mask[y * w + x]!;
  };
  // Disc samples: centre plus rings at 0.5°, 1°, 1.5°.
  const disc: [number, number][] = [[0, 0]];
  for (const [r, n] of [
    [0.5, 6],
    [1, 12],
    [1.5, 18],
  ] as const) {
    for (let k = 0; k < n; k++) {
      const t = (2 * Math.PI * k) / n;
      disc.push([r * Math.cos(t), r * Math.sin(t)]);
    }
  }
  let best: SunEvidence = { score: 0, dir: predicted };
  for (let a = -searchDeg; a <= searchDeg; a += 1) {
    for (let b = -searchDeg; b <= searchDeg; b += 1) {
      if (a * a + b * b > searchDeg * searchDeg) continue;
      const c = offset(predicted, a, b);
      let hit = 0;
      for (const [da, db] of disc) hit += clipped(offset(c, da, db));
      const score = hit / disc.length;
      if (score > best.score) best = { score, dir: c };
    }
  }
  return best;
}

export interface CorrectionOption {
  hours: number;
  /** Predicted direction of the sun if this correction is right. */
  sunDir: Vec3;
}

export interface CorrectionChoice {
  hours: number;
  /** Clipped fraction at the chosen option's sun, and the best competing one. */
  score: number;
  otherScore: number;
}

/**
 * Pick the option whose predicted sun is in the photo: a fully clipped core near it
 * (score ≥ 0.9, sun above the horizon) while every other option's spot is clearly not
 * (≤ 0.5). Otherwise null: the photo can't tell them apart (sun hidden, sky blown out).
 */
export function chooseCorrection(
  img: RgbaImage,
  rot: Mat3,
  options: CorrectionOption[],
): CorrectionChoice | null {
  const mask = clippedMask(img);
  const scored = options
    .map((o) => ({
      hours: o.hours,
      up: o.sunDir[1] > Math.sin(-1 * DEG),
      score: sunEvidence(mask, img.width, img.height, rot, o.sunDir).score,
    }))
    .map((o) => ({ ...o, score: o.up ? o.score : 0 }))
    .sort((a, b) => b.score - a.score);
  const [best, next] = scored;
  if (!best || best.score < 0.9) return null;
  const otherScore = next?.score ?? 0;
  if (otherScore > 0.5) return null;
  return { hours: best.hours, score: best.score, otherScore };
}
