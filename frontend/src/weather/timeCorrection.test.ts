import { describe, expect, it } from 'vitest';
import { panoRotation, type Mat3, type Vec3 } from '../viewer/viewMath';
import { angleBetweenDeg, sunDirection } from './sun';
import { chooseCorrection, clippedMask, sunEvidence, type RgbaImage } from './timeCorrection';

const W = 720;
const H = 360;

/** Render an equirect (through world→camera matrix m) of a blue sky with discs of light. */
function render(m: Mat3, suns: { dir: Vec3; radiusDeg: number }[], blownSky = false): RgbaImage {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const lon = ((x + 0.5) / W - 0.5) * 2 * Math.PI;
      const lat = (0.5 - (y + 0.5) / H) * Math.PI;
      const c = [Math.cos(lat) * Math.sin(lon), -Math.sin(lat), Math.cos(lat) * Math.cos(lon)];
      const d: Vec3 = [
        m[0] * c[0]! + m[3] * c[1]! + m[6] * c[2]!,
        m[1] * c[0]! + m[4] * c[1]! + m[7] * c[2]!,
        m[2] * c[0]! + m[5] * c[1]! + m[8] * c[2]!,
      ];
      let rgb = d[1] > 0 ? (blownSky ? [255, 255, 255] : [120, 160, 220]) : [90, 85, 80];
      for (const s of suns) if (angleBetweenDeg(d, s.dir) < s.radiusDeg) rgb = [255, 255, 255];
      data.set([...rgb, 255], (y * W + x) * 4);
    }
  }
  return { data, width: W, height: H };
}

describe('chooseCorrection', () => {
  const tilted = panoRotation(0, [0.25, 1.1, -0.1]);
  const asRecorded = sunDirection({ bearing: 260, altitude: 35 });
  const local = sunDirection({ bearing: 190, altitude: 52 });
  const options = [
    { hours: 0, sunDir: asRecorded },
    { hours: -3, sunDir: local },
  ];

  it('keeps the option whose sun is in the photo (through a tilted camera)', () => {
    // The real sun sits 3° from the prediction: SfM headings are off by a few degrees.
    const seen = sunDirection({ bearing: 193, altitude: 51 });
    const img = render(tilted, [{ dir: seen, radiusDeg: 2.5 }]);
    const pick = chooseCorrection(img, tilted, options);
    expect(pick?.hours).toBe(-3);
    expect(pick!.score).toBeGreaterThan(0.9);
  });

  it('finds the sun inside a big hazy bloom only if the other spot is clear', () => {
    const img = render(tilted, [{ dir: asRecorded, radiusDeg: 9 }]);
    expect(chooseCorrection(img, tilted, options)?.hours).toBe(0);
  });

  it('declines when the sun is hidden, the sky is blown out, or both spots are bright', () => {
    expect(chooseCorrection(render(tilted, []), tilted, options)).toBeNull();
    expect(chooseCorrection(render(tilted, [], true), tilted, options)).toBeNull();
    const both = render(tilted, [
      { dir: asRecorded, radiusDeg: 3 },
      { dir: local, radiusDeg: 3 },
    ]);
    expect(chooseCorrection(both, tilted, options)).toBeNull();
  });

  it('ignores an option that puts the sun below the horizon', () => {
    const below = sunDirection({ bearing: 330, altitude: -8 });
    const img = render(tilted, [{ dir: below, radiusDeg: 3 }]);
    expect(chooseCorrection(img, tilted, [{ hours: 0, sunDir: below }])).toBeNull();
  });
});

describe('sunEvidence', () => {
  it('scores a clipped disc near the prediction and nothing far away', () => {
    const level = panoRotation(90);
    const sun = sunDirection({ bearing: 120, altitude: 30 });
    const img = render(level, [{ dir: sun, radiusDeg: 2 }]);
    const mask = clippedMask(img);
    const near = sunDirection({ bearing: 124, altitude: 28 });
    const far = sunDirection({ bearing: 160, altitude: 28 });
    expect(sunEvidence(mask, W, H, level, near).score).toBeGreaterThan(0.9);
    expect(sunEvidence(mask, W, H, level, far).score).toBe(0);
  });
});
