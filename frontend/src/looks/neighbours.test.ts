import { describe, expect, it, vi } from 'vitest';
import type { BackendClient, LookInfo, LookParams } from '../backend/client';
import type { PanoMetadata } from '../core/types';
import { panoRotation } from '../viewer/viewMath';
import type { PanoLink } from '../core/types';
import { FOLLOW_RESERVE, linksAround, LooksController, type LooksView } from './LooksController';
import { DEFAULT_VIBE, findLook, lookParams } from './params';

// 12-01: looks that take after styled neighbours (backend api/neighbours.py).

const meta = (panoId: string, eastM = 0): PanoMetadata =>
  ({
    panoId,
    source: 'mapillary',
    lat: 60.17,
    lng: 24.95 + eastM / 55_500,
    heading: 90,
    capturedAt: '2024-05-05T12:00:00Z',
    links: [],
    pose: { lat: 60.17, lng: 24.95, rotation: [0.1, 0.2, 0.3] },
  }) as unknown as PanoMetadata;

const SNOW = lookParams({ ...DEFAULT_VIBE, preset: 'snow' }, null, panoRotation(0));
const info = (panoId: string, key: string, extra: Partial<LookParams> = {}): LookInfo => ({
  panoId,
  key,
  url: `/panos/${panoId}/looks/${key}.jpg`,
  params: { ...SNOW, ...extra },
  label: 'Snow',
});

describe('which look stands for a pano', () => {
  it('a look made for it beats a tour look, which beats a borrowed one', () => {
    const borrowed = info('p', 'b', { consistency: 'borrowed', anchor: 'x' });
    const tour = info('p', 't', { consistency: 'shared', anchor: 'y' });
    const own = info('p', 'o');
    const ref = info('p', 'r', { consistency: 'neighbour', anchor: 'z' });
    expect(findLook([borrowed, tour, own], SNOW)?.key).toBe('o');
    expect(findLook([borrowed, ref], SNOW)?.key).toBe('r');
    expect(findLook([borrowed, tour], SNOW)?.key).toBe('t');
    expect(findLook([borrowed], SNOW)?.key).toBe('b');
  });
});

function setup(listings: Record<string, LookInfo[]>, here = meta('p1'), near = [meta('p2', 5)]) {
  const renders: Parameters<LooksView['render']>[0][] = [];
  const view: LooksView = { render: (s) => renders.push(s) };
  const display = vi.fn();
  const job = { id: 'j1', op: 'look', status: 'queued', progress: 0, message: '', result: null, error: null };
  const requestLook = vi.fn<BackendClient['requestLook']>(async () => ({ status: 'queued', job }) as never);
  const borrowLook = vi.fn<BackendClient['borrowLook']>(async (at, params) => ({
    status: 'done',
    look: info(at.panoId, 'bbbb', { ...params, consistency: 'borrowed', anchor: 'a1' }),
  }));
  const backend = {
    baseUrl: 'http://backend',
    requestLook,
    borrowLook,
    listLooks: vi.fn(async (id: string) => listings[id] ?? []),
    waitForJob: vi.fn(async () => info(here.panoId, 'mmmm', { consistency: 'neighbour', anchor: 'rrrr' })),
    cancelJob: vi.fn(),
  } as unknown as BackendClient;
  const fetchImpl = vi.fn(async (url: string) => {
    const m = /panos\/([^/]+)\/looks\/index\.json/.exec(url);
    if (m) return new Response(JSON.stringify({ looks: listings[m[1]!] ?? [] }), { status: 200 });
    return new Response(new Blob(['jpg']), { status: 200 });
  }) as unknown as typeof fetch;
  globalThis.createImageBitmap = vi.fn(async () => ({ close: vi.fn() }) as unknown as ImageBitmap);
  const looks = new LooksController(
    {
      backend: () => backend,
      image: async () => new Blob(['img']),
      preferStored: () => false,
      rotation: () => panoRotation(0),
      captureSun: () => ({ bearing: 180, altitude: 40 }),
      display,
      current: () => here,
      fetchImpl,
      store: null,
      nearby: async () => near,
    },
    view,
  );
  looks.setOnline(true);
  looks.setVibe({ preset: 'snow' }, false);
  return { looks, renders, display, requestLook, borrowLook, backend };
}

describe('LooksController with styled neighbours', () => {
  it('borrows a look for a pano without one from a styled neighbour and shows it', async () => {
    const { looks, borrowLook, display, renders } = setup({ p2: [info('p2', 'kkkk')] });
    await looks.borrow(meta('p1'));
    const [at, , sources] = borrowLook.mock.calls[0]!;
    expect(at).toMatchObject({ panoId: 'p1', rotation: [0.1, 0.2, 0.3] });
    expect(sources).toEqual([expect.objectContaining({ panoId: 'p2', key: 'kkkk' })]);
    expect(display).toHaveBeenCalledTimes(1);
    expect(renders.at(-1)!.status).toMatchObject({ kind: 'ready', borrowed: true });
  });

  it('borrows nothing from borrowed or far-away looks, or when the pano has one', async () => {
    const lent = setup({ p2: [info('p2', 'kkkk', { consistency: 'borrowed', anchor: 'a' })] });
    await lent.looks.borrow(meta('p1'));
    expect(lent.borrowLook).not.toHaveBeenCalled();
    const far = setup({ p2: [info('p2', 'kkkk')] }, meta('p1'), [meta('p2', 200)]);
    await far.looks.borrow(meta('p1'));
    expect(far.borrowLook).not.toHaveBeenCalled();
    const has = setup({ p1: [info('p1', 'own1')], p2: [info('p2', 'kkkk')] });
    await has.looks.borrow(meta('p1'));
    expect(has.borrowLook).not.toHaveBeenCalled();
  });

  it('a new look is made with the nearest styled neighbour as its reference', async () => {
    const { looks, requestLook } = setup({ p2: [info('p2', 'kkkk')] });
    await looks.generate();
    const near = requestLook.mock.calls.at(-1)![4];
    expect(near).toMatchObject({
      at: { panoId: 'p1' },
      reference: { panoId: 'p2', key: 'kkkk' },
    });
    // The request carries the image (the backend needs the photo for the reference path).
    expect(requestLook.mock.calls.at(-1)![2]).toBeInstanceOf(Blob);
  });
});

const link = (panoId: string, heading: number, distanceM = 3): PanoLink => ({
  panoId,
  heading,
  distanceM,
  kind: 'sequence-next',
});

describe('looks that follow you (Stage 4c)', () => {
  it('picks the link ahead, behind, right and left of the view, each once', () => {
    const links = [link('a', 2), link('b', 178), link('r', 95), link('l', 268), link('far', 45, 80)];
    expect(linksAround(links, 0).map((l) => l.panoId)).toEqual(['a', 'b', 'r', 'l']);
    expect(linksAround([link('a', 0)], 0).map((l) => l.panoId)).toEqual(['a']);
  });

  async function follow(left: number, refuse: boolean) {
    vi.useFakeTimers();
    const here = { ...meta('p1'), links: [link('p2', 90), link('p3', 270)] } as PanoMetadata;
    // As in the app, the pano on screen is among the nearby ones.
    const s = setup({ p1: [info('p1', 'own1')] }, here, [here, meta('p2', 3), meta('p3', -3)]);
    if (refuse) s.borrowLook.mockRejectedValue(Object.assign(new Error('too little'), { status: 409 }));
    s.looks.setHosted(true, { neurons: 10_000 - left * 115, daily: 10_000 });
    s.looks.onArrive(here);
    await vi.advanceTimersByTimeAsync(2000);
    vi.useRealTimers();
    return s;
  }

  it('borrows the look for the panos around after arriving', async () => {
    const { borrowLook, requestLook } = await follow(50, false);
    expect(borrowLook.mock.calls.map((c) => c[0].panoId).sort()).toEqual(['p2', 'p3']);
    expect(requestLook).not.toHaveBeenCalled();
  });

  it('makes it with this pano as the reference when borrowing is refused, while quota lasts', async () => {
    const { requestLook } = await follow(50, true);
    expect(requestLook.mock.calls.map((c) => c[0]).sort()).toEqual(['p2', 'p3']);
    expect(requestLook.mock.calls[0]![4]).toMatchObject({ reference: { panoId: 'p1', key: 'own1' } });
    const low = await follow(FOLLOW_RESERVE, true);
    expect(low.requestLook).not.toHaveBeenCalled();
  });
});
