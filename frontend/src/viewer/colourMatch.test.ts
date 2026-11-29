import { describe, expect, it } from 'vitest';
import {
  IDENTITY,
  RELAX_MS,
  applyGrade,
  matchGrade,
  relaxWeight,
  statsOf,
  weighted,
  type ColourStats,
} from './colourMatch';

/** A 4×10 image whose rows alternate between two colours. */
function image(a: number[], b: number[]): Uint8ClampedArray {
  const px = new Uint8ClampedArray(4 * 10 * 4);
  for (let i = 0; i < 40; i++) px.set([...(Math.floor(i / 4) % 2 ? b : a), 255], i * 4);
  return px;
}

describe('colourMatch', () => {
  it('measures mean and spread in linear light', () => {
    const s = statsOf(image([255, 0, 0], [255, 0, 0]), 4, 10);
    expect(s.mean[0]).toBeCloseTo(1);
    expect(s.mean[1]).toBeCloseTo(0);
    expect(s.std[0]).toBeCloseTo(0);
  });

  it('a match makes one capture look like the other', () => {
    const dark = statsOf(image([40, 50, 60], [90, 100, 110]), 4, 10);
    const bright = statsOf(image([60, 70, 80], [120, 130, 140]), 4, 10);
    const shown = applyGrade(dark, matchGrade(dark, bright));
    for (let c = 0; c < 3; c++) {
      expect(shown.mean[c]).toBeCloseTo(bright.mean[c]!, 3);
      expect(shown.std[c]).toBeCloseTo(bright.std[c]!, 3);
    }
  });

  it('never applies an extreme grade', () => {
    const flat: ColourStats = { mean: [0.01, 0.01, 0.01], std: [0.001, 0.001, 0.001] };
    const busy: ColourStats = { mean: [0.8, 0.8, 0.8], std: [0.4, 0.4, 0.4] };
    const g = matchGrade(flat, busy);
    expect(Math.max(...g.gain)).toBeLessThanOrEqual(1.8);
    expect(Math.max(...g.offset.map(Math.abs))).toBeLessThanOrEqual(0.12);
  });

  it('relaxes smoothly back to the true colours', () => {
    expect(relaxWeight(0)).toBe(1);
    expect(relaxWeight(RELAX_MS)).toBe(0);
    expect(relaxWeight(RELAX_MS / 2)).toBeCloseTo(0.5);
    const g = {
      gain: [1.4, 1.2, 0.8] as [number, number, number],
      offset: [0.1, 0, -0.1] as [number, number, number],
    };
    expect(weighted(g, 0)).toEqual(IDENTITY);
    expect(weighted(g, 1)).toEqual(g);
  });
});
