/**
 * Depth scales that make two neighbouring panos agree. Each depth map is calibrated on its
 * own (ground 2.2 m below the camera), so the two meshes of a walk step can disagree on how
 * far a facade is, and the scene doubles mid-step. Scaling a pano's depth leaves it exact
 * from its own centre, so we may pick any pair (sA, sB): the one where points seen from A,
 * moved by the real SfM offset, land at B's depth of them. Robust: medians of log ratios.
 */
import { equirectUvRot, type Mat3, type Vec3 } from './viewMath';

export interface DepthGrid {
  data: Float32Array;
  width: number;
  height: number;
}

export interface DepthScales {
  a: number;
  b: number;
  /** Median |log(depth ratio)| after scaling (0 = perfect agreement). */
  residual: number;
  /** Same with no scaling, for comparison. */
  residualBefore: number;
  samples: number;
}

/** Depths at or beyond this are sky and are never scaled. */
export const SKY_DEPTH_M = 600;
/** sA tried (sB = 1 / sA): ratios up to ~2× either way. */
const SCALES = Array.from({ length: 21 }, (_, i) => Math.exp(((i - 10) / 10) * Math.log(1.45)));
/** Elevations sampled (degrees): skip the nadir (camera rig) and most of the sky. */
const ELEVATIONS = [-40, -32, -25, -18, -12, -6, 0, 6, 12, 18, 25, 32];
const YAW_STEP_DEG = 4;
/** Keep the result only if it agrees clearly better than no scaling. */
const MIN_GAIN = 0.85;

function sample(g: DepthGrid, uv: [number, number]): number {
  const x = Math.min(g.width - 1, Math.max(0, Math.floor(uv[0] * g.width)));
  const y = Math.min(g.height - 1, Math.max(0, Math.floor(uv[1] * g.height)));
  return g.data[y * g.width + x]!;
}

function median(v: number[]): number {
  if (v.length === 0) return 0;
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/**
 * Scales for A's and B's depth; `offset` is B's centre relative to A (viewer world frame,
 * metres) and the rotations take viewer-world directions into each pano (viewMath).
 * Returns null when too little is visible from both (open squares, missing depth).
 */
export function agreeingDepthScales(
  a: DepthGrid,
  rotA: Mat3,
  b: DepthGrid,
  rotB: Mat3,
  offset: Vec3,
): DepthScales | null {
  const dirs: Vec3[] = [];
  const depthA: number[] = [];
  const DEG = Math.PI / 180;
  for (const el of ELEVATIONS) {
    for (let yaw = 0; yaw < 360; yaw += YAW_STEP_DEG) {
      const d: Vec3 = [
        Math.sin(yaw * DEG) * Math.cos(el * DEG),
        Math.sin(el * DEG),
        -Math.cos(yaw * DEG) * Math.cos(el * DEG),
      ];
      const da = sample(a, equirectUvRot(d, rotA));
      if (!(da > 1 && da < 80)) continue; // sky and far points carry no scale information
      dirs.push(d);
      depthA.push(da);
    }
  }
  if (dirs.length < 60) return null;
  /** log(distance from B) − log(B's depth) for each point, with A scaled by sa. */
  const residuals = (sa: number): number[] => {
    const out: number[] = [];
    for (let i = 0; i < dirs.length; i++) {
      const d = dirs[i]!;
      const r = depthA[i]! * sa;
      const q: Vec3 = [d[0] * r - offset[0], d[1] * r - offset[1], d[2] * r - offset[2]];
      const dist = Math.hypot(q[0], q[1], q[2]);
      if (dist < 0.5) continue;
      const db = sample(b, equirectUvRot(q, rotB));
      if (!(db > 0.3 && db < SKY_DEPTH_M)) continue;
      out.push(Math.log(dist) - Math.log(db));
    }
    return out;
  };
  const spread = (r: number[], logB: number): number => median(r.map((x) => Math.abs(x - logB)));
  const r0 = residuals(1);
  if (r0.length < 60) return null;
  const before = spread(r0, 0);
  // Only the ratio between the two panos is fitted (sA · sB = 1): the overall scale stays the
  // ground calibration. Fitting both freely drifts large, because far points hide parallax.
  let best = { a: 1, cost: Infinity, after: before, n: r0.length };
  for (const sa of SCALES) {
    const r = residuals(sa);
    if (r.length < 60) continue;
    const after = spread(r, -Math.log(sa));
    const cost = after + 0.01 * Math.abs(Math.log(sa));
    if (cost < best.cost) best = { a: sa, cost, after, n: r.length };
  }
  const after = best.after;
  // Already consistent (within ~2%): keep the calibration rather than fit noise.
  if (!(after < before * MIN_GAIN) || before - after < 0.02) {
    return { a: 1, b: 1, residual: before, residualBefore: before, samples: r0.length };
  }
  return { a: best.a, b: 1 / best.a, residual: after, residualBefore: before, samples: best.n };
}
