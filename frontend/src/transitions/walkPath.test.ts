import { describe, expect, it } from 'vitest';
import { followTurn, walkPath, yawOfDir } from './walkPath';
import type { Vec3 } from '../viewer/viewMath';

const close = (a: Vec3, b: Vec3, eps = 1e-6): void => {
  for (let i = 0; i < 3; i++) expect(a[i]).toBeCloseTo(b[i]!, -Math.log10(eps));
};

describe('walkPath', () => {
  it('from rest is the straight chord, exact at both ends', () => {
    const p = walkPath([3, 0, -4], null);
    expect(p.length).toBeCloseTo(5, 6);
    close(p.at(0), [0, 0, 0]);
    close(p.at(2.5), [1.5, 0, -2]);
    close(p.at(5), [3, 0, -4]);
    close(p.dirAt(1), [0.6, 0, -0.8]);
  });

  it('continues the previous direction and turns smoothly into the new chord', () => {
    // Walking north, then a step north-east: starts heading north and turns right, past the
    // chord by half the deviation (67.5°), so the next step straightens out.
    const p = walkPath([3, 0, -3], [0, 0, -1]);
    close(p.dirAt(0), [0, 0, -1], 1e-3);
    expect(yawOfDir(p.dirAt(p.length))).toBeCloseTo(67.5, 3);
    expect(yawOfDir(p.endDir)).toBeCloseTo(67.5, 3);
    close(p.at(p.length), [3, 0, -3]);
    expect(p.length).toBeGreaterThan(Math.hypot(3, 3));
    // The heading changes monotonically (no wobble).
    let prev = yawOfDir(p.dirAt(0));
    for (let s = 0.2; s <= p.length; s += 0.2) {
      const y = yawOfDir(p.dirAt(s));
      expect(y).toBeGreaterThanOrEqual(prev - 1e-6);
      prev = y;
    }
  });

  it('consecutive steps join without a corner', () => {
    const a = walkPath([0, 0, -5], null);
    const b = walkPath([2, 0, -5], a.endDir);
    close(b.dirAt(0), a.dirAt(a.length), 1e-3);
  });

  it('the deviation from a straight street halves every step', () => {
    let dir: [number, number, number] = [Math.sin(0.3), 0, -Math.cos(0.3)]; // 17° off north
    for (let i = 0; i < 4; i++) {
      const p = walkPath([0, 0, -5], dir);
      const dev = Math.abs(yawOfDir(p.endDir));
      expect(dev).toBeCloseTo((0.3 * 180) / Math.PI / 2 ** (i + 1), 3);
      dir = p.endDir;
    }
  });

  it('a sharp turn starts straight instead of bulging out', () => {
    const p = walkPath([5, 0, 0], [0, 0, -1]); // 90° turn
    close(p.dirAt(0), [1, 0, 0], 1e-3);
    expect(p.length).toBeCloseTo(5, 6);
  });

  it('arc length parametrises the path evenly', () => {
    const p = walkPath([4, 0, -6], [0, 0, -1]);
    const n = 20;
    let prev = p.at(0);
    const steps: number[] = [];
    for (let i = 1; i <= n; i++) {
      const q = p.at((i / n) * p.length);
      steps.push(Math.hypot(q[0] - prev[0], q[2] - prev[2]));
      prev = q;
    }
    const mean = steps.reduce((x, y) => x + y) / n;
    for (const s of steps) expect(Math.abs(s - mean) / mean).toBeLessThan(0.03);
  });
});

describe('followTurn', () => {
  it('follows left turns as well as right ones (signed, across north)', () => {
    expect(followTurn(253, 252.5, 253, 0, false)).toBeCloseTo(-0.5);
    expect(followTurn(252.5, 253, 253, 0, false)).toBeCloseTo(0.5);
    expect(followTurn(0.2, 359.8, 0, 0, false)).toBeCloseTo(-0.4);
  });

  it('only while the view looks along the way (ahead, or behind when backing up)', () => {
    expect(followTurn(180, 179, 270, 0, false)).toBe(0); // looking 90° to the side
    expect(followTurn(180, 179, 200, 0, false)).toBeCloseTo(-1); // 20° to the right
    expect(followTurn(180, 179, 160, 0, false)).toBeCloseTo(-1); // 20° to the left
    expect(followTurn(180, 179, 0, 0, true)).toBeCloseTo(-1); // backing up, looking back
    // The turn not yet followed counts: the view is where the path was.
    expect(followTurn(180, 179, 250, 60, false)).toBeCloseTo(-1);
  });
});
