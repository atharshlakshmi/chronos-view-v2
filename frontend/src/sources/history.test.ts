import { describe, expect, it } from 'vitest';
import { fromEnu } from '../core/geo';
import { capturesByYear, type HistoryCandidate } from './history';

const origin = { lat: 60.16784, lng: 24.95513 };
const at = (
  id: string,
  east: number,
  north: number,
  iso: string,
  seq: string,
): HistoryCandidate => ({
  panoId: id,
  ...fromEnu(origin, { x: east, y: north }),
  capturedAt: Date.parse(iso),
  sequenceId: seq,
});

describe('capturesByYear', () => {
  const current = at('cur', 0, 0, '2026-05-05T12:00:00Z', 's26');
  const cands = [
    current,
    at('same-seq', 3, 0, '2026-05-05T12:00:01Z', 's26'), // same sequence: ignored
    at('2017-far', 9, 0, '2017-05-30T14:00:00Z', 's17a'),
    at('2017-near', 1, 0, '2017-05-30T15:00:00Z', 's17b'), // closest 2017 wins
    at('2021', 0, 8.8, '2021-07-04T11:00:00Z', 's21'),
    at('2026-other', 2, 0, '2026-03-01T10:00:00Z', 's26b'), // current represents 2026
    at('too-far', 0, 40, '2019-06-30T16:00:00Z', 's19'),
  ];

  it('picks the closest capture per year from other sequences', () => {
    const h = capturesByYear(current, cands);
    expect(h.map((c) => [c.year, c.panoId])).toEqual([
      [2017, '2017-near'],
      [2021, '2021'],
      [2026, 'cur'],
    ]);
    expect(h.find((c) => c.year === 2026)!.isCurrent).toBe(true);
    expect(h.find((c) => c.year === 2021)!.distanceM).toBeCloseTo(8.8, 1);
  });

  it('reports a single year when nothing else is near', () => {
    expect(capturesByYear(current, [current, cands[6]!]).map((c) => c.year)).toEqual([2026]);
  });
});
