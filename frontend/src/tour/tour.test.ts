import { describe, expect, it, vi } from 'vitest';
import type { BackendClient, Route, RouteLook } from '../backend/client';
import type { PanoLink, PanoMetadata } from '../core/types';
import { PlaceSearch } from '../map/search';
import { DEFAULT_VIBE, type Vibe } from '../looks/params';
import type { PanoSource } from '../sources/PanoSource';
import { lookForVibe, routeLength, toStop, TourController, type TourState } from './TourController';

const toStopOf = (i: number) => toStop(meta(i));

const meta = (i: number): PanoMetadata =>
  ({
    panoId: `p${i}`,
    source: 'mapillary',
    lat: 60,
    lng: 25 + (i * 5) / 55_600,
    heading: 90,
    capturedAt: '2026-05-05T12:14:00Z',
    attribution: '© t / Mapillary, CC-BY-SA 4.0',
    license: 'CC-BY-SA-4.0',
    links: [],
  }) as PanoMetadata;

const look = (over: Partial<RouteLook> = {}): RouteLook => ({
  id: 'L1',
  label: 'Snow',
  vibe: { preset: 'snow', prompt: '', seed: 7, size: 'standard', sun: null, engine: 'hosted' },
  consistency: 'shared',
  stops: { p0: { key: 'k0', url: '/panos/p0/looks/k0.jpg' } },
  meanWarpError: 12,
  ...over,
});

function setup(vibe: Partial<Vibe> = {}) {
  let current = meta(0);
  let v: Vibe = { ...DEFAULT_VIBE, ...vibe };
  const states: TourState[] = [];
  // Links: each pano links to the next one east (90°) and back west.
  const source = {
    getLinks: vi.fn(async (id: string): Promise<PanoLink[]> => {
      const i = Number(id.slice(1));
      return [
        { panoId: `p${i + 1}`, heading: 90, distanceM: 5, kind: 'sequence-next' },
        ...(i > 0
          ? [{ panoId: `p${i - 1}`, heading: 270, distanceM: 5, kind: 'sequence-prev' as const }]
          : []),
        { panoId: `x${i}`, heading: 0, distanceM: 8, kind: 'nearby' },
      ];
    }),
    getMetadata: vi.fn(async (id: string) => meta(Number(id.slice(1)))),
  } as unknown as PanoSource;
  const backend = {
    saveRoute: vi.fn(async (r: Route) => ({ ...r, looks: [] })),
    listRoutes: vi.fn(async () => []),
  } as unknown as BackendClient;
  const goTo = vi.fn(async (id: string) => {
    current = meta(Number(id.slice(1)));
  });
  const tour = new TourController(
    {
      backend: () => backend,
      source: () => source,
      current: () => current,
      goTo,
      map: { setRoute: vi.fn(), flyTo: vi.fn() },
      vibe: () => v,
      setVibe: (p) => (v = { ...v, ...p }),
      captureSun: () => ({ bearing: 200, altitude: 40 }),
      looksChanged: vi.fn(),
      fetchImpl: vi.fn(async () => new Response('{"routes":[]}')) as unknown as typeof fetch,
    },
    { render: (s) => states.push(s) },
  );
  return { tour, states, goTo, backend, vibe: () => v, at: () => current };
}

describe('TourController', () => {
  it('follows the street ahead along sequence links and saves the route', async () => {
    const { tour, backend, states } = setup();
    await tour.followAhead(4, 80);
    expect(tour.route!.stops.map((s) => s.panoId)).toEqual(['p0', 'p1', 'p2', 'p3']);
    expect(backend.saveRoute).toHaveBeenCalledTimes(1);
    expect(Math.round(states.at(-1)!.lengthM)).toBe(15);
  });

  it('records a walk, then plays it back stop by stop', async () => {
    const { tour, goTo, at } = setup();
    tour.startRecording();
    tour.onArrive(meta(1));
    tour.onArrive(meta(1)); // same pano again: not added twice
    tour.onArrive(meta(2));
    await tour.stopRecording();
    expect(tour.route!.stops.map((s) => s.panoId)).toEqual(['p0', 'p1', 'p2']);
    await tour.step(1);
    expect(goTo).toHaveBeenLastCalledWith('p1', true);
    expect(at().panoId).toBe('p1');
    await tour.step(-1);
    expect(at().panoId).toBe('p0');
  });

  it('shows the route look for the picked look and consistency, or offers to make it', () => {
    const { tour, vibe, states } = setup();
    tour.route = { id: 'demo', name: 'Demo', stops: [toStopOf(0), toStopOf(1)], looks: [look()] };
    expect(tour.resolveLook(meta(0))).toBeUndefined(); // no look picked
    tour.setConsistency('shared');
    tour.pickLook('snow');
    expect(vibe().preset).toBe('snow');
    expect(tour.resolveLook(meta(0))?.key).toBe('k0');
    expect(tour.resolveLook(meta(5))).toBeUndefined(); // not on this route look
    let s = states.at(-1)!;
    expect([s.preset, s.consistency, s.readyStops]).toEqual(['snow', 'shared', 1]);
    // Independent Snow isn't made for this route: nothing shows, and it can be made.
    tour.setConsistency(null);
    s = states.at(-1)!;
    expect(tour.resolveLook(meta(0))).toBeUndefined();
    expect([s.consistency, s.readyStops, s.activeLook]).toEqual([null, 0, null]);
    // Back to the photo.
    tour.pickLook(null);
    expect(vibe().preset).toBeNull();
    expect(states.at(-1)!.preset).toBeNull();
  });
});

describe('lookForVibe and routeLength', () => {
  it('matches the look and the consistency, newest first', () => {
    const route: Route = {
      id: 'r',
      name: 'r',
      stops: [],
      looks: [look({ id: 'new' }), look({ id: 'old' }), look({ id: 'ind', consistency: null })],
    };
    const v = { ...DEFAULT_VIBE, preset: 'snow' };
    expect(lookForVibe(route, v, 'shared')?.id).toBe('new');
    expect(lookForVibe(route, v, null)?.id).toBe('ind');
    expect(lookForVibe(route, { ...v, preset: 'cyberpunk' }, 'shared')).toBeNull();
    // Tour looks made by the local model (Stage 5) are not reused for hosted looks.
    const local = {
      ...route,
      looks: [look({ id: 'local', vibe: { ...route.looks[0]!.vibe, engine: null } })],
    };
    expect(lookForVibe(local, v, 'shared')).toBeNull();
    expect(routeLength([meta(0), meta(1), meta(3)])).toBeCloseTo(15, 0);
  });
});

describe('PlaceSearch', () => {
  it('searches on request only, caches answers and spaces requests out', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify([
            {
              lat: '60.1678',
              lon: '24.9553',
              display_name: 'Kauppatori, Helsinki, Finland',
              addresstype: 'square',
            },
          ]),
        ),
    );
    const s = new PlaceSearch(fetchImpl as unknown as typeof fetch);
    const t0 = Date.now();
    const [p] = await s.search('  Kauppatori ');
    expect(p).toMatchObject({ lat: 60.1678, lng: 24.9553, kind: 'square' });
    await s.search('kauppatori');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await s.search('Senate Square');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1000); // ≤ 1 request per second
    expect(await s.search('x')).toEqual([]);
  });
});
