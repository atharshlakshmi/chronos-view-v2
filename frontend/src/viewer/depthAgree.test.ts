import { describe, expect, it } from 'vitest';
import { agreeingDepthScales, type DepthGrid } from './depthAgree';
import { panoRotation, type Mat3, type Vec3 } from './viewMath';

const W = 256;
const H = 128;

/** Depth of a street canyon (facades 6 m east and west, ground 2.2 m down) seen from `c`. */
function canyon(c: Vec3, rot: Mat3, scale: number): DepthGrid {
  const data = new Float32Array(W * H);
  // Inverse of rot (orthonormal): camera direction -> viewer world.
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const lon = (x / W - 0.5) * 2 * Math.PI;
      const lat = (0.5 - (y + 0.5) / H) * Math.PI;
      const cam: Vec3 = [Math.cos(lat) * Math.sin(lon), -Math.sin(lat), Math.cos(lat) * Math.cos(lon)];
      const d: Vec3 = [
        rot[0] * cam[0] + rot[3] * cam[1] + rot[6] * cam[2],
        rot[1] * cam[0] + rot[4] * cam[1] + rot[7] * cam[2],
        rot[2] * cam[0] + rot[5] * cam[1] + rot[8] * cam[2],
      ];
      let t = Infinity;
      if (d[1] < -1e-6) t = Math.min(t, (-2.2 - 0) / d[1]);
      if (d[0] > 1e-6) t = Math.min(t, (6 - c[0]) / d[0]);
      if (d[0] < -1e-6) t = Math.min(t, (-6 - c[0]) / d[0]);
      data[y * W + x] = Number.isFinite(t) && t < 300 ? t * scale : 650;
    }
  }
  return { data, width: W, height: H };
}

describe('agreeingDepthScales', () => {
  const rotA = panoRotation(0);
  const rotB = panoRotation(30);
  const offset: Vec3 = [1.5, 0, -5];

  it('keeps calibrated, consistent depth as it is', () => {
    const a = canyon([0, 0, 0], rotA, 1);
    const b = canyon(offset, rotB, 1);
    const r = agreeingDepthScales(a, rotA, b, rotB, offset)!;
    expect(r.a).toBeCloseTo(1, 1);
    expect(r.b).toBeCloseTo(1, 1);
    expect(r.residualBefore).toBeLessThan(0.02);
  });

  it('recovers a pano whose depth came out too short', () => {
    const a = canyon([0, 0, 0], rotA, 1);
    const b = canyon(offset, rotB, 0.75); // B thinks everything is 25% nearer
    const r = agreeingDepthScales(a, rotA, b, rotB, offset)!;
    expect(r.residual).toBeLessThan(r.residualBefore * 0.5);
    expect(r.b / r.a).toBeCloseTo(1 / 0.75, 1);
  });

  it('returns null without enough geometry', () => {
    const empty: DepthGrid = { data: new Float32Array(W * H).fill(650), width: W, height: H };
    expect(agreeingDepthScales(empty, rotA, empty, rotB, offset)).toBeNull();
  });
});
