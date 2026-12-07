/**
 * The camera's path for one walk step: a cubic Hermite curve from the current pano (origin)
 * to the next one (`end`), horizontal only. A step that continues a walk starts along the
 * previous step's direction, so consecutive steps join with a continuous direction (no
 * corner at each pano). Both ends stay exactly on the panos.
 *
 * The end direction overshoots the chord by half the start's deviation, on the other side:
 * the heading then turns one way only through the step (a curve that must end along its
 * chord swings back), and the deviation halves every step, so a street with slightly
 * zig-zagging panos is walked nearly straight instead of snaking.
 */
import { angleDiffDeg } from '../core/geo';
import type { Vec3 } from '../viewer/viewMath';

/** Beyond this turn a continued step starts straight (a smooth curve would bulge out). */
const MAX_SMOOTH_TURN_DEG = 70;
const SAMPLES = 32;

export interface WalkPath {
  /** Arc length, metres. */
  length: number;
  /** Unit horizontal direction at the end (the next step's start direction). */
  endDir: Vec3;
  /** Point at arc length s (clamped to the path). */
  at(s: number): Vec3;
  /** Unit horizontal direction of travel at arc length s. */
  dirAt(s: number): Vec3;
}

function unit(x: number, z: number): Vec3 {
  const l = Math.hypot(x, z) || 1;
  return [x / l, 0, z / l];
}

/**
 * Path to `end` (viewer world frame, metres; y is ignored). `startDir` is the direction the
 * camera was already moving in (null when starting from rest).
 */
export function walkPath(end: Vec3, startDir: Vec3 | null): WalkPath {
  const [ex, , ez] = end;
  const chord = Math.hypot(ex, ez);
  const c = unit(ex, ez);
  let t0 = c;
  let t1 = c;
  if (startDir && chord > 1e-6) {
    const s = unit(startDir[0], startDir[2]);
    const cos = s[0] * c[0] + s[2] * c[2];
    if (cos >= Math.cos((MAX_SMOOTH_TURN_DEG * Math.PI) / 180)) {
      t0 = s;
      // Signed angle from the chord to the start direction (x-z plane).
      const dev = Math.atan2(c[0] * s[2] - c[2] * s[0], cos);
      const a = -0.5 * dev;
      t1 = unit(c[0] * Math.cos(a) - c[2] * Math.sin(a), c[0] * Math.sin(a) + c[2] * Math.cos(a));
    }
  }
  // Tangent magnitude = chord length: the usual choice for a curve close to its chord.
  const m0x = t0[0] * chord;
  const m0z = t0[2] * chord;
  const m1x = t1[0] * chord;
  const m1z = t1[2] * chord;
  const point = (u: number): [number, number] => {
    const u2 = u * u;
    const u3 = u2 * u;
    const h10 = u3 - 2 * u2 + u;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = u3 - u2;
    return [h10 * m0x + h01 * ex + h11 * m1x, h10 * m0z + h01 * ez + h11 * m1z];
  };
  const tangent = (u: number): Vec3 => {
    const u2 = u * u;
    const d10 = 3 * u2 - 4 * u + 1;
    const d01 = -6 * u2 + 6 * u;
    const d11 = 3 * u2 - 2 * u;
    return unit(d10 * m0x + d01 * ex + d11 * m1x, d10 * m0z + d01 * ez + d11 * m1z);
  };
  // Arc-length table, so the walk speed is the speed along the curve.
  const lengths = new Float64Array(SAMPLES + 1);
  let prev = point(0);
  for (let i = 1; i <= SAMPLES; i++) {
    const p = point(i / SAMPLES);
    lengths[i] = lengths[i - 1]! + Math.hypot(p[0] - prev[0], p[1] - prev[1]);
    prev = p;
  }
  const length = lengths[SAMPLES]!;
  const paramAt = (s: number): number => {
    if (length <= 1e-9) return s > 0 ? 1 : 0;
    const target = Math.min(length, Math.max(0, s));
    let lo = 0;
    let hi = SAMPLES;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (lengths[mid]! < target) lo = mid;
      else hi = mid;
    }
    const span = lengths[hi]! - lengths[lo]!;
    const f = span > 0 ? (target - lengths[lo]!) / span : 0;
    return (lo + f) / SAMPLES;
  };
  return {
    length,
    endDir: t1,
    at: (s) => {
      const u = paramAt(s);
      if (u >= 1) return [ex, 0, ez];
      const [x, z] = point(u);
      return [x, 0, z];
    },
    dirAt: (s) => tangent(paramAt(s)),
  };
}

/** Compass yaw (degrees) of a viewer-world direction (x east, z south). */
export function yawOfDir(d: Vec3): number {
  return (Math.atan2(d[0], -d[2]) * 180) / Math.PI;
}

/** While walking, the view turns with the path if it looks within this of the way ahead. */
export const TURN_WITH_PATH_DEG = 65;

/**
 * How much the view should turn as the path's direction goes from `prevYaw` to `yaw`
 * (degrees, signed), or 0: only when the view (with the turn it hasn't followed yet, `lag`)
 * looks roughly along the way, ahead or (walking backwards) behind.
 */
export function followTurn(prevYaw: number, yaw: number, viewYaw: number, lag: number, backwards: boolean): number {
  const delta = angleDiffDeg(prevYaw, yaw);
  if (Math.abs(delta) < 1e-4 || Math.abs(delta) > 20) return 0;
  const ahead = backwards ? yaw + 180 : yaw;
  return Math.abs(angleDiffDeg(ahead + lag, viewYaw)) > TURN_WITH_PATH_DEG ? 0 : delta;
}
