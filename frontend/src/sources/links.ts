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

/**
 * Navigation links for `current`: previous/next in its own sequence, plus the best pano per
 * 45° sector from other captures (so arrows also appear at junctions). Within a sector we
 * take the capture closest in time among those nearly as close as the nearest, so walking
 * stays in roughly the same era.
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
  const picks = [...bySector.values()].map((list) => {
    const nearest = Math.min(...list.map((x) => x.d));
    const pool = list.filter((x) => x.d <= Math.max(nearest * 1.5, nearest + 3));
    return pool.sort(
      (a, b) =>
        Math.abs(a.c.capturedAt - current.capturedAt) -
          Math.abs(b.c.capturedAt - current.capturedAt) || a.d - b.d,
    )[0]!;
  });
  // Nearer picks win when two sectors' picks end up within minSeparationDeg of each other.
  for (const x of picks.sort((a, b) => a.d - b.d)) add(x, 'nearby');

  return links.sort((a, b) => a.heading - b.heading);
}
