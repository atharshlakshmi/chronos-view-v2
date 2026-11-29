import { describe, expect, it } from 'vitest';
import { advanceBody, BODY_MOTION, BODY_REST, bodyOffset, type BodyState } from './bodyMotion';

describe('body motion', () => {
  it('is zero at rest', () => {
    expect(bodyOffset(BODY_REST, [0, 0, -1])).toEqual({ offset: [0, 0, 0], roll: 0 });
  });

  it('bobs once per footstep at walking speed and fades out when stopping', () => {
    let s: BodyState = BODY_REST;
    const dt = 1 / 60;
    for (let i = 0; i < 180; i++) s = advanceBody(s, 1.4, dt);
    expect(s.envelope).toBeGreaterThan(0.95);
    // 3 s at 1.4 m/s = 4.2 m = ~5.8 footsteps.
    expect(s.phase).toBeCloseTo((1.4 * 3) / BODY_MOTION.stepLength, 3);
    const ys: number[] = [];
    for (let i = 0; i < 60; i++) {
      s = advanceBody(s, 1.4, dt);
      ys.push(bodyOffset(s, [0, 0, -1]).offset[1]);
    }
    const range = Math.max(...ys) - Math.min(...ys);
    expect(range).toBeGreaterThan(0.03);
    expect(range).toBeLessThan(0.05);
    for (let i = 0; i < 240; i++) s = advanceBody(s, 0, dt);
    expect(s.envelope).toBeLessThan(0.01);
    expect(Math.abs(bodyOffset(s, [0, 0, -1]).roll)).toBeLessThan(0.01);
  });

  it('sways sideways to the walking direction', () => {
    const s: BodyState = { phase: 0.5, envelope: 1 }; // quarter of a stride: full sway
    const north = bodyOffset(s, [0, 0, -1]).offset;
    expect(Math.abs(north[0])).toBeCloseTo(BODY_MOTION.sway, 6);
    expect(north[2]).toBeCloseTo(0, 9);
    const east = bodyOffset(s, [1, 0, 0]).offset;
    expect(east[0]).toBeCloseTo(0, 9);
    expect(Math.abs(east[2])).toBeCloseTo(BODY_MOTION.sway, 6);
  });
});
