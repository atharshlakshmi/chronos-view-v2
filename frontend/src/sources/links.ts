import { angleDiffDeg, bearingDeg, haversineM, wrapDeg } from '../core/geo';
import type { PanoLink } from '../core/types';

export interface LinkCandidate {
  panoId: string;
  lat: number;
  lng: number;
  /** Epoch milliseconds. */
  capturedAt: number;
  sequenceId?: string;
}

export interface LinkOptions {
  /** Ignore panos closer than this (stationary duplicates). */
  minDistM?: number;
  /** Max distance for cross-sequence links. */
  maxDistM?: number;
  /** Max distance for sequence prev/next. */
  seqMaxDistM?: number;
  /** Two links closer than this in bearing collapse into one. */
  minSeparationDeg?: number;
}

const DEFAULTS: Required<LinkOptions> = {
  minDistM: 2,
  maxDistM: 25,
  seqMaxDistM: 30,
  minSeparationDeg: 30,
};

const SECTORS = 8;
const DAY_MS = 24 * 3600 * 1000;

/**
 * Extra "distance" (metres) for switching capture: a pano from the same run is free, one
 * from the same day costs a little, another day (other light, weather, season) costs more
 * the further away in time. So at a junction a same-day pano 12 m away beats one from
 * years ago 4 m away, and the light doesn't jump.
 */
export function eraPenaltyM(current: LinkCandidate, c: LinkCandidate): number {
  if (current.sequenceId && c.sequenceId === current.sequenceId) return 0;
  const days = Math.abs(c.capturedAt - current.capturedAt) / DAY_MS;
  if (days < 0.5) return 2;
  return 6 + 6 * Math.min(1, days / 365);
}

/**
 * Navigation links for `current`: previous/next in its own sequence, plus the best pano per
 * 45° sector from other captures (so arrows also appear at junctions). Within a sector we
 * take the best by distance plus eraPenaltyM, so walking stays in the same run, day and era
 * where it can.
 */
export function buildLinks(
  current: LinkCandidate,
  candidates: LinkCandidate[],
  options: LinkOptions = {},
): PanoLink[] {
  const o = { ...DEFAULTS, ...options };
  const others = candidates
    .filter((c) => c.panoId !== current.panoId)
    .map((c) => ({ c, d: haversineM(current, c), b: bearingDeg(current, c) }))
    .filter((x) => x.d >= o.minDistM);

  const links: PanoLink[] = [];
  const add = (x: { c: LinkCandidate; d: number; b: number }, kind: PanoLink['kind']): void => {
    if (links.some((l) => Math.abs(angleDiffDeg(l.heading, x.b)) < o.minSeparationDeg)) return;
    if (links.some((l) => l.panoId === x.c.panoId)) return;
    links.push({ panoId: x.c.panoId, heading: x.b, distanceM: x.d, kind });
  };

  if (current.sequenceId) {
    const seq = others.filter((x) => x.c.sequenceId === current.sequenceId && x.d <= o.seqMaxDistM);
    const before = seq.filter((x) => x.c.capturedAt < current.capturedAt);
    const after = seq.filter((x) => x.c.capturedAt > current.capturedAt);
    const prev = before.sort((a, b) => b.c.capturedAt - a.c.capturedAt)[0];
    const next = after.sort((a, b) => a.c.capturedAt - b.c.capturedAt)[0];
    if (next) add(next, 'sequence-next');
    if (prev) add(prev, 'sequence-prev');
  }

  const bySector = new Map<number, typeof others>();
  for (const x of others) {
    if (x.d > o.maxDistM) continue;
    const s = Math.floor(wrapDeg(x.b + 180 / SECTORS) / (360 / SECTORS)) % SECTORS;
    const list = bySector.get(s);
    if (list) list.push(x);
    else bySector.set(s, [x]);
  }
  const score = (x: (typeof others)[number]): number => x.d + eraPenaltyM(current, x.c);
  const picks = [...bySector.values()].map(
    (list) => list.sort((a, b) => score(a) - score(b) || a.d - b.d)[0]!,
  );
  // Nearer picks win when two sectors' picks end up within minSeparationDeg of each other.
  for (const x of picks.sort((a, b) => a.d - b.d)) add(x, 'nearby');

  return links.sort((a, b) => a.heading - b.heading);
}
