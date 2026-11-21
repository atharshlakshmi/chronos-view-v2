import { describe, expect, it } from 'vitest';
import { fromEnu } from '../core/geo';
import { yearCountCells } from './multiYear';

const origin = { lat: 60.16784, lng: 24.95513 };
const p = (east: number, north: number, year: number) => ({
  ...fromEnu(origin, { x: east, y: north }),
  year,
});

describe('yearCountCells', () => {
  it('counts distinct years per spot, merging neighbouring cells', () => {
    const cells = yearCountCells(
      [p(1, 1, 2017), p(2, 1, 2017), p(11, 1, 2021), p(3, 2, 2026), p(200, 200, 2018)],
      origin,
    );
    const near = cells.filter((c) => c.yearCount === 3);
    expect(near.length).toBe(2); // the two adjacent cells both see 2017, 2021, 2026
    expect(cells.find((c) => c.yearCount === 1)).toBeDefined(); // the isolated 2018 capture
  });
});
