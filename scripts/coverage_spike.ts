/**
 * Coverage spike: scores candidate cities by multi-year Mapillary 360° coverage.
 *
 *   cd scripts && npm install && npx tsx coverage_spike.ts [--radius 2000] [--city "Name:lat,lng" ...]
 *
 * Uses Mapillary vector tiles (z14 `image` layer: is_pano, captured_at, sequence_id,
 * creator_id, quality_score). Tiles are cached in data/spike/tiles/; the full results
 * are written to data/spike/results.json. Token comes from VITE_MAPILLARY_TOKEN in ../.env.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { bearingDeg, haversineM, toEnu, type LatLng } from '../frontend/src/core/geo';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TILE_DIR = join(ROOT, 'data/spike/tiles');
const OUT = join(ROOT, 'data/spike/results.json');
const Z = 14;

const CELL_M = 10; // grid cell for "same spot"
const MATCH_M = 15; // a pano from another year within this distance counts as the same spot
const ROUTE_LEN = 20; // stops per route candidate
const MIN_STEP_M = 3; // drop near-duplicate consecutive panos (stationary camera)
const MAX_GAP_M = 40; // a bigger jump inside a sequence breaks the route

interface City {
  name: string;
  center: LatLng;
}

const DEFAULT_CITIES: City[] = [
  { name: 'Berkeley campus', center: { lat: 37.8703, lng: -122.2595 } },
  { name: 'San Francisco downtown', center: { lat: 37.788, lng: -122.4075 } },
  { name: 'Seattle downtown', center: { lat: 47.6062, lng: -122.3321 } },
  { name: 'Amsterdam centre', center: { lat: 52.373, lng: 4.8924 } },
  { name: 'Helsinki centre', center: { lat: 60.1699, lng: 24.9384 } },
  { name: 'Copenhagen centre', center: { lat: 55.6761, lng: 12.5683 } },
  { name: 'Berlin Mitte', center: { lat: 52.52, lng: 13.405 } },
  { name: 'Paris centre', center: { lat: 48.8566, lng: 2.3522 } },
  { name: 'Zurich centre', center: { lat: 47.3769, lng: 8.5417 } },
  { name: 'Tokyo Marunouchi', center: { lat: 35.6812, lng: 139.7671 } },
];

interface Pano {
  id: string;
  lat: number;
  lng: number;
  capturedAt: number;
  year: number;
  sequenceId: string;
  creatorId: string;
  compass: number | null;
  quality: number | null;
  x: number;
  y: number;
}

// ---------- tiles ----------

function lngLatToTile(lat: number, lng: number, z: number): { x: number; y: number } {
  const n = 2 ** z;
  const r = (lat * Math.PI) / 180;
  return {
    x: Math.floor(((lng + 180) / 360) * n),
    y: Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n),
  };
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

async function getTile(token: string, x: number, y: number): Promise<Uint8Array> {
  const path = join(TILE_DIR, `${Z}-${x}-${y}.pbf`);
  try {
    return new Uint8Array(await readFile(path));
  } catch {
    // not cached yet
  }
  const url = `https://tiles.mapillary.com/maps/vtp/mly1_public/2/${Z}/${x}/${y}?access_token=${token}`;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url);
    if (res.status === 429 && attempt < 5) {
      await sleep(1000 * 2 ** attempt);
      continue;
    }
    if (!res.ok) throw new Error(`tile ${Z}/${x}/${y}: HTTP ${res.status}`);
    const buf = new Uint8Array(await res.arrayBuffer());
    await writeFile(path, buf);
    return buf;
  }
}

async function loadPanos(token: string, city: City, radiusM: number): Promise<Pano[]> {
  const dLat = (radiusM / 111_320) * 1.05;
  const dLng = dLat / Math.cos((city.center.lat * Math.PI) / 180);
  const a = lngLatToTile(city.center.lat + dLat, city.center.lng - dLng, Z);
  const b = lngLatToTile(city.center.lat - dLat, city.center.lng + dLng, Z);
  const panos: Pano[] = [];
  for (let tx = a.x; tx <= b.x; tx++) {
    for (let ty = a.y; ty <= b.y; ty++) {
      const tile = new VectorTile(new PbfReader(await getTile(token, tx, ty)));
      const layer = tile.layers.image;
      if (!layer) continue;
      for (let i = 0; i < layer.length; i++) {
        const f = layer.feature(i);
        const p = f.properties;
        if (!p.is_pano) continue;
        const geom = f.toGeoJSON(tx, ty, Z).geometry;
        if (geom.type !== 'Point') continue;
        const [lng, lat] = geom.coordinates as [number, number];
        if (haversineM(city.center, { lat, lng }) > radiusM) continue;
        // NB: ids are int64 but the decoder returns JS numbers, so ids above 2^53 come back
        // corrupted. Fine for counting; anything that fetches an image must resolve ids via
        // the Graph API (string ids) instead.
        const capturedAt = Number(p.captured_at);
        const e = toEnu(city.center, { lat, lng });
        panos.push({
          id: String(p.id),
          lat,
          lng,
          capturedAt,
          year: new Date(capturedAt).getUTCFullYear(),
          sequenceId: String(p.sequence_id),
          creatorId: String(p.creator_id),
          compass: typeof p.compass_angle === 'number' ? p.compass_angle : null,
          quality: typeof p.quality_score === 'number' ? p.quality_score : null,
          x: e.x,
          y: e.y,
        });
      }
    }
  }
  return panos;
}

// ---------- analysis ----------

class Grid {
  private cells = new Map<string, Pano[]>();
  constructor(panos: Pano[]) {
    for (const p of panos) {
      const k = this.key(Math.floor(p.x / CELL_M), Math.floor(p.y / CELL_M));
      const list = this.cells.get(k);
      if (list) list.push(p);
      else this.cells.set(k, [p]);
    }
  }
  private key(cx: number, cy: number): string {
    return `${cx},${cy}`;
  }
  /** Panos within radiusM of p (radiusM must be ≤ 2·CELL_M). */
  near(p: { x: number; y: number }, radiusM: number): Pano[] {
    const cx = Math.floor(p.x / CELL_M);
    const cy = Math.floor(p.y / CELL_M);
    const out: Pano[] = [];
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        for (const q of this.cells.get(this.key(cx + dx, cy + dy)) ?? []) {
          if (Math.hypot(q.x - p.x, q.y - p.y) <= radiusM) out.push(q);
        }
      }
    }
    return out;
  }
  entries(): IterableIterator<[string, Pano[]]> {
    return this.cells.entries();
  }
}

/** Years available "at" pano p: its own plus other years within MATCH_M. */
function yearsAt(grid: Grid, p: Pano): number[] {
  return [...new Set(grid.near(p, MATCH_M).map((q) => q.year))].sort();
}

interface Spot {
  lat: number;
  lng: number;
  years: number[];
  panoIdsByYear: Record<number, string>;
}

function multiYearSpots(grid: Grid): { cells2: number; cells3: number; top: Spot[] } {
  let cells2 = 0;
  let cells3 = 0;
  const spots: Spot[] = [];
  for (const [, panos] of grid.entries()) {
    const rep = panos[0]!;
    const near = grid.near(rep, MATCH_M);
    const byYear: Record<number, Pano> = {};
    for (const q of near) {
      const cur = byYear[q.year];
      const d = Math.hypot(q.x - rep.x, q.y - rep.y);
      if (!cur || d < Math.hypot(cur.x - rep.x, cur.y - rep.y)) byYear[q.year] = q;
    }
    const years = Object.keys(byYear).map(Number).sort();
    if (years.length >= 2) cells2++;
    if (years.length >= 3) cells3++;
    if (years.length >= 2) {
      spots.push({
        lat: rep.lat,
        lng: rep.lng,
        years,
        panoIdsByYear: Object.fromEntries(years.map((y) => [y, byYear[y]!.id])),
      });
    }
  }
  spots.sort((a, b) => b.years.length - a.years.length || spread(b.years) - spread(a.years));
  // Keep spatially distinct spots (≥ 50 m apart).
  const top: Spot[] = [];
  for (const s of spots) {
    if (top.every((t) => haversineM(t, s) > 50)) top.push(s);
    if (top.length === 8) break;
  }
  return { cells2, cells3, top };
}

function spread(years: number[]): number {
  return years.length ? years[years.length - 1]! - years[0]! : 0;
}

interface Route {
  sequenceId: string;
  year: number;
  startId: string;
  endId: string;
  start: LatLng;
  end: LatLng;
  lengthM: number;
  multiYearStops: number;
  /** Mean number of years available per stop (including the route's own year). */
  meanYearsPerStop: number;
  otherYears: number[];
  meanQuality: number | null;
  panoIds: string[];
}

function routeCandidates(panos: Pano[], grid: Grid): Route[] {
  const bySeq = new Map<string, Pano[]>();
  for (const p of panos) {
    const l = bySeq.get(p.sequenceId);
    if (l) l.push(p);
    else bySeq.set(p.sequenceId, [p]);
  }
  const routes: Route[] = [];
  for (const [seqId, seqPanos] of bySeq) {
    seqPanos.sort((a, b) => a.capturedAt - b.capturedAt);
    // Dedupe stationary frames, split on gaps.
    const runs: Pano[][] = [[]];
    for (const p of seqPanos) {
      const run = runs[runs.length - 1]!;
      const prev = run[run.length - 1];
      if (!prev) {
        run.push(p);
        continue;
      }
      const d = Math.hypot(p.x - prev.x, p.y - prev.y);
      if (d < MIN_STEP_M) continue;
      if (d > MAX_GAP_M) runs.push([p]);
      else run.push(p);
    }
    let best: Route | null = null;
    for (const run of runs) {
      if (run.length < ROUTE_LEN) continue;
      const stopYears = run.map((p) => yearsAt(grid, p).filter((y) => y !== p.year));
      for (let i = 0; i + ROUTE_LEN <= run.length; i++) {
        const win = run.slice(i, i + ROUTE_LEN);
        const ys = stopYears.slice(i, i + ROUTE_LEN);
        const multi = ys.filter((y) => y.length > 0).length;
        const meanYears = 1 + ys.reduce((sum, y) => sum + y.length, 0) / ROUTE_LEN;
        if (best && (multi < best.multiYearStops || (multi === best.multiYearStops && meanYears <= best.meanYearsPerStop))) continue;
        let len = 0;
        for (let k = 1; k < win.length; k++) len += Math.hypot(win[k]!.x - win[k - 1]!.x, win[k]!.y - win[k - 1]!.y);
        const qs = win.map((p) => p.quality).filter((q): q is number => q !== null);
        best = {
          sequenceId: seqId,
          year: win[0]!.year,
          startId: win[0]!.id,
          endId: win[win.length - 1]!.id,
          start: { lat: win[0]!.lat, lng: win[0]!.lng },
          end: { lat: win[win.length - 1]!.lat, lng: win[win.length - 1]!.lng },
          lengthM: Math.round(len),
          multiYearStops: multi,
          meanYearsPerStop: meanYears,
          otherYears: [...new Set(ys.flat())].sort(),
          meanQuality: qs.length ? qs.reduce((s, q) => s + q, 0) / qs.length : null,
          panoIds: win.map((p) => p.id),
        };
      }
    }
    if (best) routes.push(best);
  }
  routes.sort(
    (a, b) =>
      b.multiYearStops - a.multiYearStops ||
      b.meanYearsPerStop - a.meanYearsPerStop ||
      (b.meanQuality ?? 0) - (a.meanQuality ?? 0),
  );
  // Keep routes that don't start in the same place.
  const out: Route[] = [];
  for (const r of routes) {
    if (out.every((o) => haversineM(o.start, r.start) > 100)) out.push(r);
    if (out.length === 3) break;
  }
  return out;
}

/** Compass angle vs. direction of travel, to sanity-check the heading convention. */
function headingVsTravel(panos: Pano[]): { n: number; within30: number; near180: number } {
  const bySeq = new Map<string, Pano[]>();
  for (const p of panos) (bySeq.get(p.sequenceId) ?? bySeq.set(p.sequenceId, []).get(p.sequenceId)!).push(p);
  let n = 0;
  let within30 = 0;
  let near180 = 0;
  for (const seq of bySeq.values()) {
    seq.sort((a, b) => a.capturedAt - b.capturedAt);
    for (let i = 1; i < seq.length; i++) {
      const a = seq[i - 1]!;
      const b = seq[i]!;
      if (a.compass === null || Math.hypot(b.x - a.x, b.y - a.y) < 3) continue;
      const travel = bearingDeg(a, b);
      const d = Math.abs(((a.compass - travel + 540) % 360) - 180);
      n++;
      if (d <= 30) within30++;
      if (d >= 150) near180++;
    }
  }
  return { n, within30, near180 };
}

interface CityResult {
  name: string;
  center: LatLng;
  panos: number;
  sequences: number;
  creators: number;
  perYear: Record<number, number>;
  multiYearCells2: number;
  multiYearCells3: number;
  maxYearsAtSpot: number;
  meanQuality: number | null;
  score: number;
  topSpots: Spot[];
  routes: Route[];
  heading: { n: number; within30: number; near180: number };
}

function analyse(city: City, panos: Pano[]): CityResult {
  const grid = new Grid(panos);
  const perYear: Record<number, number> = {};
  for (const p of panos) perYear[p.year] = (perYear[p.year] ?? 0) + 1;
  const spots = multiYearSpots(grid);
  const routes = routeCandidates(panos, grid);
  const qs = panos.map((p) => p.quality).filter((q): q is number => q !== null);
  // Score: multi-year spots dominate, 3+ year spots count extra, plus the best route's multi-year stops.
  const best = routes[0];
  const score = Math.round(
    spots.cells2 + 3 * spots.cells3 + 10 * (best ? best.multiYearStops * best.meanYearsPerStop : 0),
  );
  return {
    name: city.name,
    center: city.center,
    panos: panos.length,
    sequences: new Set(panos.map((p) => p.sequenceId)).size,
    creators: new Set(panos.map((p) => p.creatorId)).size,
    perYear,
    multiYearCells2: spots.cells2,
    multiYearCells3: spots.cells3,
    maxYearsAtSpot: spots.top[0]?.years.length ?? 1,
    meanQuality: qs.length ? qs.reduce((s, q) => s + q, 0) / qs.length : null,
    score,
    topSpots: spots.top,
    routes,
    heading: headingVsTravel(panos),
  };
}

// ---------- main ----------

function parseArgs(argv: string[]): { radiusM: number; cities: City[] } {
  let radiusM = 2000;
  const extra: City[] = [];
  let only = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--radius') radiusM = Number(argv[++i]);
    else if (a === '--only') only = true;
    else if (a === '--city') {
      const m = /^(.+):(-?[\d.]+),(-?[\d.]+)$/.exec(argv[++i] ?? '');
      if (!m) throw new Error('--city expects "Name:lat,lng"');
      extra.push({ name: m[1]!, center: { lat: Number(m[2]), lng: Number(m[3]) } });
    }
  }
  return { radiusM, cities: only ? extra : [...DEFAULT_CITIES, ...extra] };
}

async function main(): Promise<void> {
  process.loadEnvFile(join(ROOT, '.env'));
  const token = process.env.VITE_MAPILLARY_TOKEN?.trim();
  if (!token || token.includes('replace_me')) {
    console.error('Set VITE_MAPILLARY_TOKEN in .env (see README).');
    process.exit(1);
  }
  const { radiusM, cities } = parseArgs(process.argv.slice(2));
  await mkdir(TILE_DIR, { recursive: true });

  const results: CityResult[] = [];
  for (const city of cities) {
    process.stdout.write(`${city.name}… `);
    const panos = await loadPanos(token, city, radiusM);
    const r = analyse(city, panos);
    results.push(r);
    console.log(`${r.panos} panos, score ${r.score}`);
  }
  results.sort((a, b) => b.score - a.score);
  await writeFile(OUT, JSON.stringify({ radiusM, generatedAt: new Date().toISOString(), results }, null, 2));

  console.log(`\n## Ranked (radius ${radiusM} m)\n`);
  console.log('| # | City | Panos | Seqs | Creators | Years (count) | ≥2-yr cells | ≥3-yr cells | Max yrs at a spot | Best route: multi-yr stops, mean yrs/stop | Mean quality | Score |');
  console.log('|---|---|---|---|---|---|---|---|---|---|---|---|');
  results.forEach((r, i) => {
    const years = Object.entries(r.perYear)
      .map(([y, n]) => `${y}:${n}`)
      .join(' ');
    console.log(
      `| ${i + 1} | ${r.name} | ${r.panos} | ${r.sequences} | ${r.creators} | ${years} | ${r.multiYearCells2} | ${r.multiYearCells3} | ${r.maxYearsAtSpot} | ${r.routes[0]?.multiYearStops ?? 0}/${ROUTE_LEN}, ${r.routes[0]?.meanYearsPerStop.toFixed(1) ?? '–'} | ${r.meanQuality?.toFixed(2) ?? '–'} | ${r.score} |`,
    );
  });
  for (const r of results.slice(0, 4)) {
    console.log(`\n### ${r.name}`);
    console.log(`heading vs travel: ${r.heading.within30}/${r.heading.n} within 30°, ${r.heading.near180} near 180°`);
    for (const rt of r.routes) {
      console.log(
        `route seq ${rt.sequenceId} (${rt.year}) ${rt.lengthM} m, multi-year stops ${rt.multiYearStops}/${ROUTE_LEN}, ${rt.meanYearsPerStop.toFixed(1)} yrs/stop, other years [${rt.otherYears.join(', ')}], start ${rt.start.lat.toFixed(5)},${rt.start.lng.toFixed(5)} img ${rt.startId}`,
      );
    }
    for (const s of r.topSpots.slice(0, 5)) {
      console.log(`spot ${s.lat.toFixed(5)},${s.lng.toFixed(5)} years [${s.years.join(', ')}] ${JSON.stringify(s.panoIdsByYear)}`);
    }
  }
  console.log(`\nFull results: ${OUT}`);
}

await main();
