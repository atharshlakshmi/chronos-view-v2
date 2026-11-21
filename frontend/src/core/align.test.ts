import { describe, expect, it } from 'vitest';
import {
  correctedPanoRotation,
  directionFor,
  equirectUvRot,
  panoRotation,
  yawPitchOf,
} from '../viewer/viewMath';
import { estimateYawOffset, type EquirectPixels } from './align';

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
