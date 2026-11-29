import { describe, expect, it } from 'vitest';
import { advanceWalk, WALK_MOTION, WALK_SPEEDS, type WalkState } from './walkMotion';

const DT = 1 / 60;

/** Run one step; returns the frames taken and the speed at the end. */
function step(
  dist: number,
  v0: number,
  held: boolean,
): { frames: number; v: number; maxDv: number } {
  let st: WalkState = { s: 0, v: v0 };
  let frames = 0;
  let maxDv = 0;
  while (st.s < dist - 1e-3 && frames < 2000) {
    const next = advanceWalk(st, dist, DT, held);
    maxDv = Math.max(maxDv, Math.abs(next.v - st.v));
    st = next;
    frames++;
  }
  return { frames, v: st.v, maxDv };
}

describe('advanceWalk', () => {
  it('a single tap accelerates, then brakes to land on the pano', () => {
    const r = step(5, 0, false);
    expect(r.v).toBeLessThanOrEqual(WALK_MOTION.minSpeed + 1e-9);
    expect(r.frames * DT).toBeGreaterThan(0.6);
    expect(r.frames * DT).toBeLessThan(1.6);
  });

  it('held steps chain at cruising speed with no jump in speed', () => {
    let v = 0;
    const speeds: number[] = [];
    for (const dist of [5, 3, 6, 4.5]) {
      const r = step(dist, v, true);
      // Speed never jumps more than one frame of acceleration.
      expect(r.maxDv).toBeLessThanOrEqual(WALK_MOTION.accel * DT + 1e-9);
      v = r.v;
      speeds.push(v);
    }
    expect(speeds.slice(1).every((s) => Math.abs(s - WALK_MOTION.cruise) < 1e-6)).toBe(true);
  });

  it('releasing mid-step slows down smoothly to the pano', () => {
    let st: WalkState = { s: 0, v: WALK_MOTION.cruise };
    let maxDv = 0;
    while (st.s < 6 - 1e-3) {
      const next = advanceWalk(st, 6, DT, false);
      maxDv = Math.max(maxDv, Math.abs(next.v - st.v));
      st = next;
    }
    expect(st.v).toBeLessThan(1.5);
    expect(maxDv).toBeLessThanOrEqual(WALK_MOTION.brake * DT + 1e-9);
  });

  it('walking pace cruises at about 1.6 m/s and still lands on the pano', () => {
    const p = WALK_SPEEDS.walk;
    let st: WalkState = { s: 0, v: 0 };
    let frames = 0;
    while (st.s < 20 - 1e-3 && frames < 4000) {
      st = advanceWalk(st, 20, DT, true, p);
      frames++;
    }
    expect(st.v).toBeCloseTo(p.cruise, 6);
    let tap: WalkState = { s: 0, v: 0 };
    frames = 0;
    while (tap.s < 5 - 1e-3 && frames < 4000) {
      tap = advanceWalk(tap, 5, DT, false, p);
      frames++;
    }
    expect(tap.v).toBeLessThanOrEqual(p.minSpeed + 1e-9);
    // A 5 m tap at a walking pace takes a few seconds, like walking it.
    expect(frames * DT).toBeGreaterThan(3);
    expect(frames * DT).toBeLessThan(6);
  });
});
