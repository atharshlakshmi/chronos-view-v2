import { describe, expect, it } from 'vitest';
import { directionFor, proxyDirection, type Vec3 } from '../viewer/viewMath';
import { crossfadeTransition } from './crossfade';
import { depthWarpTransition } from './depthWarp';
import { JUMP_MS, jumpTransition } from './jump';
import { otherWalkOption, walkOption, WALK_OPTIONS } from './registry';
import { proxyWalkTransition as walkTransition } from './walk';
import { yearSwitchTransition } from './yearSwitch';

describe('transitions', () => {
  for (const tr of [
    walkTransition,
    depthWarpTransition,
    crossfadeTransition,
    yearSwitchTransition,
    jumpTransition,
  ]) {
    it(`${tr.name}: exact endpoints, monotonic`, () => {
      expect(tr.frame(0)).toMatchObject({ mix: 0, travel: 0 });
      expect(tr.frame(1).mix).toBeCloseTo(1, 9);
      expect([0, 1]).toContain(Math.round(tr.frame(1).travel * 1e9) / 1e9);
      let prev = tr.frame(0);
      for (let t = 0.05; t <= 1; t += 0.05) {
        const f = tr.frame(t);
        expect(f.mix).toBeGreaterThanOrEqual(prev.mix);
        expect(f.travel).toBeGreaterThanOrEqual(prev.travel);
        prev = f;
      }
    });
  }

  it('moving transitions always re-project; crossfade never moves', () => {
    for (const t of [0.1, 0.5, 0.9]) {
      expect(walkTransition.frame(t).warp).toBe('proxy');
      expect(depthWarpTransition.frame(t).warp).toBe('depth');
      expect(yearSwitchTransition.frame(t).warp).toBe('depth');
      expect(crossfadeTransition.frame(t)).toMatchObject({ warp: 'none', travel: 0 });
    }
  });

  it('registry: depth warp and the jump only; retired ids fall back to depth warp', () => {
    expect(WALK_OPTIONS.map((o) => o.id)).toEqual(['depth', 'jump']);
    expect(walkOption('jump').transition).toBe(jumpTransition);
    for (const old of ['proxy', 'crossfade', 'nope', null]) {
      expect(walkOption(old).transition).toBe(depthWarpTransition);
    }
    expect(otherWalkOption(walkOption('depth')).id).toBe('jump');
    expect(otherWalkOption(walkOption('jump')).id).toBe('depth');
    expect(walkOption('jump').matchColour).toBe(false);
  });

  it("jump: Mapillary's cut, camera there at once, 16-frame smootherstep dissolve", () => {
    expect(jumpTransition.durationMs(2)).toBeCloseTo(266.67, 1);
    expect(jumpTransition.durationMs(19)).toBe(JUMP_MS);
    expect(jumpTransition.frame(0)).toEqual({ travel: 0, mix: 0, warp: 'none' });
    for (const t of [0.01, 0.5, 0.99]) {
      expect(jumpTransition.frame(t)).toMatchObject({ travel: 1, warp: 'none' });
    }
    expect(jumpTransition.frame(0.5).mix).toBeCloseTo(0.5, 9);
    expect(jumpTransition.frame(0.25).mix).toBeCloseTo(0.103515625, 9);
    expect(jumpTransition.mixAt).toBeUndefined(); // timed, not walked
  });

  it('walk duration grows with distance within bounds', () => {
    expect(walkTransition.durationMs(1)).toBe(550);
    expect(walkTransition.durationMs(5)).toBeGreaterThan(walkTransition.durationMs(2));
    expect(walkTransition.durationMs(100)).toBe(1100);
  });
});

describe('proxy re-projection', () => {
  const origin: Vec3 = [0, 0, 0];

  it('is the identity when the camera is at the pano centre', () => {
    for (const [y, p] of [
      [0, 0],
      [90, -30],
      [200, 45],
      [300, -80],
    ] as const) {
      const rd = directionFor(y, p);
      const d = proxyDirection(origin, rd, origin);
      const len = Math.hypot(...d);
      d.forEach((v, i) => expect(v / len).toBeCloseTo(rd[i]!, 9));
    }
  });

  it('a ground point seen after stepping forward matches its direction from the pano', () => {
    // Pano at origin; camera walks 4 m north (−z). Ground point 6 m north of the camera,
    // 2.2 m below it, is 10 m north of the pano.
    const cam: Vec3 = [0, 0, -4];
    const rd = directionFor(0, (-Math.atan2(2.2, 6) * 180) / Math.PI);
    const d = proxyDirection(cam, rd, origin);
    expect(d[0]).toBeCloseTo(0, 9);
    expect(d[1]).toBeCloseTo(-2.2, 9);
    expect(d[2]).toBeCloseTo(-10, 9);
  });

  it('keeps the sky at infinity', () => {
    const up = directionFor(30, 60);
    expect(proxyDirection([3, 0, -2], up, origin)).toEqual(up);
  });
});
