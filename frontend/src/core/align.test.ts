import { describe, expect, it } from 'vitest';
import {
  correctedPanoRotation,
  directionFor,
  equirectUvRot,
  panoRotation,
  yawPitchOf,
} from '../viewer/viewMath';
import {
  estimateDepthScale,
  estimateYawOffset,
  estimateYawOffsetWithDepth,
  type EquirectPixels,
} from './align';
import type { DepthMap } from './depthMap';

/** Deterministic street-like texture in *world* yaw: bars of varying width/brightness plus a skyline. */
function worldScene(yawDeg: number, elDeg: number): number {
  let v = 0.5;
  let seed = 7;
  for (let i = 0; i < 40; i++) {
    seed = (seed * 16807) % 2147483647;
    const centre = (seed % 3600) / 10;
    seed = (seed * 16807) % 2147483647;
    const width = 0.5 + (seed % 60) / 10;
    seed = (seed * 16807) % 2147483647;
    const top = 5 + (seed % 300) / 10;
    const d = Math.abs(((yawDeg - centre + 540) % 360) - 180);
    if (d < width && elDeg < top) v += i % 2 ? 0.25 : -0.2;
  }
  return Math.min(1, Math.max(0, v));
}

/** Render the scene into an equirect captured with the given heading (level camera). */
function render(headingDeg: number, yawErrorDeg = 0, w = 512): EquirectPixels {
  const h = w / 2;
  const lum = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const el = 90 - ((y + 0.5) / h) * 180;
    for (let x = 0; x < w; x++) {
      // column u looks at yaw heading + (u - 0.5)*360; the "true" content is offset by the error
      const yaw = headingDeg + ((x + 0.5) / w - 0.5) * 360 + yawErrorDeg;
      lum[y * w + x] = worldScene(((yaw % 360) + 360) % 360, el);
    }
  }
  return { width: w, height: h, lum };
}

describe('yaw correction', () => {
  it('samples the pano as if the world were turned by the offset', () => {
    for (const [h, off, yaw, pitch] of [
      [262, 3.5, 10, 0],
      [40, -7, 200, 25],
      [0, 90, 300, -40],
    ] as const) {
      const a = equirectUvRot(directionFor(yaw, pitch), correctedPanoRotation(h, undefined, off));
      const b = equirectUvRot(directionFor(yaw + off, pitch), panoRotation(h));
      expect(a[0]).toBeCloseTo(b[0], 9);
      expect(a[1]).toBeCloseTo(b[1], 9);
    }
    expect(yawPitchOf(directionFor(30, 10)).yaw).toBeCloseTo(30);
  });
});

describe('estimateYawOffset', () => {
  const a = render(262);
  const rotA = panoRotation(262);

  it('returns ~0 for an already aligned capture with a different heading', () => {
    const b = render(40);
    const r = estimateYawOffset(a, rotA, b, panoRotation(40));
    expect(Math.abs(r.bestDeg)).toBeLessThan(0.3);
    expect(r.applied).toBe(false); // no gain over SfM, so nothing applied
  });

  it('recovers a heading error of a few degrees', () => {
    for (const err of [-3.7, 2.1, 6.4]) {
      const b = render(120, err); // B's content is shifted by err relative to its SfM heading
      const r = estimateYawOffset(a, rotA, b, panoRotation(120));
      expect(r.applied).toBe(true);
      // Content at world yaw ψ appears in B at ψ - err, so B must be sampled at ψ - err... i.e. offset = -err
      expect(r.offsetDeg).toBeCloseTo(-err, 0);
    }
  });

  it('refuses a shift outside the search window', () => {
    const b = render(120, 25);
    const r = estimateYawOffset(a, rotA, b, panoRotation(120));
    expect(r.applied).toBe(false);
    expect(r.offsetDeg).toBe(0);
  });

  it('applying the correction aligns the captures', () => {
    const b = render(120, 4.2);
    const r = estimateYawOffset(a, rotA, b, panoRotation(120));
    const again = estimateYawOffset(a, rotA, b, correctedPanoRotation(120, undefined, r.offsetDeg));
    expect(Math.abs(again.bestDeg)).toBeLessThan(0.3);
  });
});

/**
 * A street-like scene with real geometry: the texture lives on a vertical cylinder of radius
 * R around A (A sees exactly worldScene(yaw, el)). B stands `pos` metres away, so it sees the
 * same facades from another angle (parallax), plus a heading error.
 */
const R = 12;
function renderFrom(pos: [number, number], headingDeg: number, yawErrorDeg: number, w = 512) {
  const h = w / 2;
  const lum = new Float32Array(w * h);
  const [px, pz] = pos; // viewer frame: x east, z south
  for (let y = 0; y < h; y++) {
    const el = ((90 - ((y + 0.5) / h) * 180) * Math.PI) / 180;
    for (let x = 0; x < w; x++) {
      const yaw = ((headingDeg + ((x + 0.5) / w - 0.5) * 360 + yawErrorDeg) * Math.PI) / 180;
      // Horizontal ray from (px, pz) towards yaw; hit the cylinder |p| = R.
      const dx = Math.sin(yaw);
      const dz = -Math.cos(yaw);
      const b = px * dx + pz * dz;
      const t = -b + Math.sqrt(b * b - (px * px + pz * pz - R * R));
      const hx = px + t * dx;
      const hz = pz + t * dz;
      const height = t * Math.tan(el);
      const az = (Math.atan2(hx, -hz) * 180) / Math.PI;
      const elFromA = (Math.atan2(height, R) * 180) / Math.PI;
      lum[y * w + x] = worldScene(((az % 360) + 360) % 360, elFromA);
    }
  }
  return { width: w, height: h, lum };
}

function cylinderDepth(w = 512): DepthMap {
  const h = w / 2;
  const data = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const el = ((90 - ((y + 0.5) / h) * 180) * Math.PI) / 180;
    data.fill(Math.min(650, R / Math.max(1e-3, Math.cos(el))), y * w, (y + 1) * w);
  }
  return { width: w, height: h, data };
}

describe('estimateYawOffsetWithDepth', () => {
  const a = renderFrom([0, 0], 262, 0);
  const pos: [number, number] = [5, -4]; // 6.4 m away
  const rotB = (yaw: number) => correctedPanoRotation(180, undefined, yaw);

  it('recovers the heading error of a capture several metres away', () => {
    for (const err of [0, 3]) {
      const b = renderFrom(pos, 180, err);
      const r = estimateYawOffsetWithDepth(a, panoRotation(262), cylinderDepth(), b, rotB, [
        pos[0],
        0,
        pos[1],
      ]);
      expect(Math.abs(r.offsetDeg + err)).toBeLessThan(0.5); // offset = −err (see above)
    }
  });

  it('is not pulled by parallax the way the image-only estimate is', () => {
    const b = renderFrom(pos, 180, 0); // no heading error at all
    const plain = estimateYawOffset(a, panoRotation(262), b, panoRotation(180));
    const depth = estimateYawOffsetWithDepth(a, panoRotation(262), cylinderDepth(), b, rotB, [
      pos[0],
      0,
      pos[1],
    ]);
    expect(Math.abs(depth.offsetDeg)).toBeLessThan(0.5);
    expect(Math.abs(plain.bestDeg)).toBeGreaterThan(1); // parallax mistaken for heading error
  });
});

describe('estimateDepthScale', () => {
  const a = renderFrom([0, 0], 262, 0);
  const pos: [number, number] = [5, -4];
  const b = renderFrom(pos, 180, 0);
  const posB: [number, number, number] = [pos[0], 0, pos[1]];

  it('finds the factor that corrects a depth map that is too short', () => {
    const half = cylinderDepth();
    half.data = half.data.map((v) => (v < 600 ? v / 2 : v)); // depth 2× too near
    const r = estimateDepthScale(a, panoRotation(262), half, b, panoRotation(180), posB);
    expect(r.scale).not.toBeNull();
    expect(r.scale!).toBeGreaterThan(1.6);
    expect(r.scale!).toBeLessThan(2.4);
    expect(r.score).toBeGreaterThan(r.plainScore);
  });

  it('keeps a correct depth map at ~1×', () => {
    const r = estimateDepthScale(a, panoRotation(262), cylinderDepth(), b, panoRotation(180), posB);
    expect(r.scale!).toBeGreaterThan(0.8);
    expect(r.scale!).toBeLessThan(1.25);
  });
});
