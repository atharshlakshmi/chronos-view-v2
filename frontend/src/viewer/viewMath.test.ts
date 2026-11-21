import { describe, expect, it } from 'vitest';
import { uToYaw } from '../core/geo';
import { directionFor, equirectUv, horizontalFov, yawPitchOf } from './viewMath';

describe('viewer maths', () => {
  it('north is −z, east is +x, up is +y', () => {
    const n = directionFor(0, 0);
    const e = directionFor(90, 0);
    expect(n[2]).toBeCloseTo(-1);
    expect(e[0]).toBeCloseTo(1);
    expect(directionFor(0, 90)[1]).toBeCloseTo(1);
  });

  it('yaw/pitch round-trip', () => {
    for (const [y, p] of [
      [0, 0],
      [45, 10],
      [200, -30],
      [359, 60],
    ] as const) {
      const r = yawPitchOf(directionFor(y, p));
      expect(r.yaw).toBeCloseTo(y, 9);
      expect(r.pitch).toBeCloseTo(p, 9);
    }
  });

  it('shader uv agrees with the geo.ts equirect convention', () => {
    for (const heading of [0, 77.8, 259.34, 350]) {
      for (const u of [0.01, 0.25, 0.5, 0.75, 0.99]) {
        const [uu, v] = equirectUv(directionFor(uToYaw(u, heading), 0), heading);
        expect(uu).toBeCloseTo(u, 9);
        expect(v).toBeCloseTo(0.5, 9);
      }
    }
    expect(equirectUv(directionFor(0, 89.999), 0)[1]).toBeCloseTo(0, 4); // up = top row
  });

  it('horizontal fov widens with aspect', () => {
    expect(horizontalFov(90, 1)).toBeCloseTo(90);
    expect(horizontalFov(60, 2)).toBeGreaterThan(90);
  });
});

describe('pano rotation (SfM levelling)', () => {
  it('without SfM rotation, reproduces the heading convention exactly', async () => {
    const { panoRotation, equirectUvRot } = await import('./viewMath');
    for (const heading of [0, 90, 262.1, 359]) {
      const m = panoRotation(heading);
      for (const [yaw, pitch] of [
        [heading, 0],
        [heading + 90, 20],
        [heading - 135, -40],
      ] as const) {
        const a = equirectUvRot(directionFor(yaw, pitch), m);
        const b = equirectUv(directionFor(yaw, pitch), heading);
        expect(a[0]).toBeCloseTo(b[0], 9);
        expect(a[1]).toBeCloseTo(b[1], 9);
      }
    }
  });

  it('levels a real tilted Mapillary capture (kino, 2026, pitched 22.6° down)', async () => {
    const { panoRotation, equirectUvRot } = await import('./viewMath');
    // Pano 4306556579595747: computed_compass_angle 262.1, camera pitched down 22.6°.
    const m = panoRotation(262.1, ROTATION_FIXTURE);
    // The camera's forward axis (image centre) points 22.6° below the horizon at bearing 262.1.
    const [u, v] = equirectUvRot(directionFor(262.1, -22.6), m);
    expect(u).toBeCloseTo(0.5, 2);
    expect(v).toBeCloseTo(0.5, 2);
    // So a level ray along the heading lands well above the image centre.
    expect(equirectUvRot(directionFor(262.1, 0), m)[1]).toBeLessThan(0.4);
  });
});

/** computed_rotation of Mapillary image 4306556579595747, fetched 2026-11-20. */
const ROTATION_FIXTURE: [number, number, number] = [
  1.5023515140558, 1.5554471298274, -1.1345304127623,
];
