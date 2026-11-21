import { haversineM } from '../core/geo';
import type { HistoricalCapture } from '../core/types';

export interface HistoryCandidate {
  panoId: string;
  lat: number;
  lng: number;
  /** Epoch milliseconds. */
  capturedAt: number;
  sequenceId?: string;
  creator?: string;
}

/** Default "same spot" radius (PLAN Stage 2: 10–15 m). */
export const HISTORY_RADIUS_M = 15;

/**
 * Captures of the same spot from other years: within radiusM, from other sequences, closest
 * per year; the current pano always represents its own year. Sorted by year.
 */
export function capturesByYear(
  current: HistoryCandidate,
  candidates: HistoryCandidate[],
  radiusM = HISTORY_RADIUS_M,
): HistoricalCapture[] {
  const yearOf = (c: HistoryCandidate): number => new Date(c.capturedAt).getUTCFullYear();
  const best = new Map<number, { c: HistoryCandidate; d: number }>();
  best.set(yearOf(current), { c: current, d: 0 });
  for (const c of candidates) {
    if (c.panoId === current.panoId) continue;
    if (current.sequenceId && c.sequenceId === current.sequenceId) continue;
    const d = haversineM(current, c);
    if (d > radiusM) continue;
    const y = yearOf(c);
    const prev = best.get(y);
    if (!prev || (prev.c !== current && d < prev.d)) best.set(y, { c, d });
  }
  return [...best.entries()]
    .sort(([a], [b]) => a - b)
    .map(([year, { c, d }]) => ({
      panoId: c.panoId,
      year,
      capturedAt: new Date(c.capturedAt).toISOString(),
      lat: c.lat,
      lng: c.lng,
      distanceM: d,
      sequenceId: c.sequenceId,
      creator: c.creator,
      isCurrent: c.panoId === current.panoId,
    }));
}
