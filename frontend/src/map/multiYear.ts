import { toEnu, type LatLng } from '../core/geo';

export interface CapturePoint {
  lat: number;
  lng: number;
  year: number;
}

export interface SpotCell {
  lat: number;
  lng: number;
  /** Distinct capture years within matchM of this cell's points. */
  yearCount: number;
}

/**
 * Bucket 360° captures into cellM cells and count distinct years per cell, including the 8
 * neighbouring cells (so captures a few metres apart across a cell edge still match; same
 * idea as the Stage 0 spike). One point per cell.
 */
export function yearCountCells(points: CapturePoint[], origin: LatLng, cellM = 10): SpotCell[] {
  const cells = new Map<string, { lat: number; lng: number; years: Set<number> }>();
  const key = (x: number, y: number): string => `${x},${y}`;
  for (const p of points) {
    const e = toEnu(origin, p);
    const k = key(Math.floor(e.x / cellM), Math.floor(e.y / cellM));
    const cell = cells.get(k);
    if (cell) cell.years.add(p.year);
    else cells.set(k, { lat: p.lat, lng: p.lng, years: new Set([p.year]) });
  }
  const out: SpotCell[] = [];
  for (const [k, cell] of cells) {
    const [cx, cy] = k.split(',').map(Number) as [number, number];
    const years = new Set(cell.years);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        if (dx || dy) for (const y of cells.get(key(cx + dx, cy + dy))?.years ?? []) years.add(y);
      }
    }
    out.push({ lat: cell.lat, lng: cell.lng, yearCount: years.size });
  }
  return out;
}
