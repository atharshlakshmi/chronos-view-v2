import { describe, expect, it } from 'vitest';
import { fromEnu } from '../core/geo';
import { buildLinks, type LinkCandidate } from './links';

const origin = { lat: 60.16786, lng: 24.95529 };
const YEAR = 365 * 24 * 3600 * 1000;

function at(id: string, east: number, north: number, t: number, seq?: string): LinkCandidate {
  return { panoId: id, ...fromEnu(origin, { x: east, y: north }), capturedAt: t, sequenceId: seq };
}

describe('buildLinks', () => {
  // A sequence driving east along a street, 8 m apart, 1 s apart.
  const street = [-16, -8, 0, 8, 16].map((x, i) => at(`s${i}`, x, 0, 1000 * i, 'east'));
  const current = street[2]!;

  it('links previous and next in the same sequence', () => {
    const links = buildLinks(current, street);
    const next = links.find((l) => l.kind === 'sequence-next')!;
    const prev = links.find((l) => l.kind === 'sequence-prev')!;
    expect(next.panoId).toBe('s3');
    expect(next.heading).toBeCloseTo(90, 0);
    expect(next.distanceM).toBeCloseTo(8, 0);
    expect(prev.panoId).toBe('s1');
    expect(prev.heading).toBeCloseTo(270, 0);
    expect(links).toHaveLength(2); // s0/s4 are in the same directions, so they collapse
  });

  it('adds cross-street links at a junction', () => {
    const cross = [at('n1', 0, 10, 5 * YEAR, 'north'), at('n2', 0, -9, 5 * YEAR, 'north')];
    const links = buildLinks(current, [...street, ...cross]);
    const headings = links.map((l) => Math.round(l.heading)).sort((a, b) => a - b);
    expect(headings).toEqual([0, 90, 180, 270]);
    expect(links.find((l) => Math.round(l.heading) === 0)!.kind).toBe('nearby');
  });

  it('ignores stationary duplicates and far panos', () => {
    const links = buildLinks(current, [
      current,
      at('dup', 0.5, 0.5, 9, 'x'),
      at('far', 0, 60, 9, 'x'),
    ]);
    expect(links).toEqual([]);
  });

  it('prefers a capture from the same era among similarly close candidates', () => {
    const old = at('old', 0.5, 12, -6 * YEAR, 'a'); // slightly closer, 6 years earlier
    const recent = at('recent', -0.5, 13, 2000, 'b'); // about the same distance, same day
    const links = buildLinks(current, [old, recent]);
    expect(links.map((l) => l.panoId)).toEqual(['recent']);
  });

  it('at a junction, a same-day capture further away beats an old one close by', () => {
    const old = at('old', 0, 5, -4 * YEAR, 'a'); // 5 m north, 4 years earlier
    const sameDay = at('today', 0, 14, 3600 * 1000, 'b'); // 14 m north, an hour later
    const links = buildLinks(current, [...street, old, sameDay]);
    expect(links.find((l) => Math.round(l.heading) === 0)!.panoId).toBe('today');
  });

  it('still takes another era when nothing from this one is near', () => {
    const old = at('old', 0, 5, -4 * YEAR, 'a');
    const sameDayFar = at('today', 0, 24, 3600 * 1000, 'b');
    const links = buildLinks(current, [...street, old, sameDayFar]);
    expect(links.find((l) => Math.round(l.heading) === 0)!.panoId).toBe('old');
  });

  it('returns links sorted by heading', () => {
    const cands = [at('a', 10, 10, 0, 'q'), at('b', -10, -10, 0, 'q'), at('c', -10, 10, 0, 'q')];
    const hs = buildLinks(at('me', 0, 0, 0, 'z'), cands).map((l) => l.heading);
    expect(hs).toEqual([...hs].sort((a, b) => a - b));
  });
});
