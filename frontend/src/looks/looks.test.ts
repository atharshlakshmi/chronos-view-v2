import { describe, expect, it, vi } from 'vitest';
import type { BackendClient, LookInfo, LookParams } from '../backend/client';
import type { PanoMetadata } from '../core/types';
import { panoRotation } from '../viewer/viewMath';
import { LooksController, type LooksView } from './LooksController';
import {
  DEFAULT_VIBE,
  effectiveDetail,
  findLook,
  isArtistic,
  findLookOrLegacy,
  lookParams,
  sameParams,
  sunInImage,
  vibeLabel,
} from './params';

describe('typed and painterly looks (12-01)', () => {
  it('a typed look is sent trimmed to the hosted model; a preset wins over old text', () => {
    const rot = panoRotation(0);
    const typed = lookParams({ ...DEFAULT_VIBE, prompt: '  a foggy autumn morning ' }, null, rot);
    expect(typed).toMatchObject({ preset: null, prompt: 'a foggy autumn morning', engine: 'hosted', scope: null });
    expect(lookParams({ ...DEFAULT_VIBE, prompt: 'x'.repeat(400) }, null, rot).prompt).toHaveLength(300);
    expect(vibeLabel({ ...DEFAULT_VIBE, prompt: 'neon rain' })).toBe('“neon rain”');
    expect(lookParams({ ...DEFAULT_VIBE, preset: 'autumn' }, null, rot).scope).toBe('regions');
  });

  it('painterly looks never get the photo detail back', () => {
    expect(isArtistic({ preset: 'pixel-art', prompt: '' })).toBe(true);
    expect(isArtistic({ preset: 'film-noir', prompt: '' })).toBe(false);
    expect(isArtistic({ preset: null, prompt: 'the square as a watercolor sketch' })).toBe(true);
    expect(isArtistic({ preset: null, prompt: 'a street lit by oil lamps' })).toBe(false);
    expect(effectiveDetail({ preset: 'watercolour', prompt: '' }, 0.6)).toBe(0);
    expect(effectiveDetail({ preset: 'snow', prompt: '' }, 0.6)).toBe(0.6);
  });
});

describe('sunInImage', () => {
  it('puts the sun where the equirect shows that compass direction', () => {
    // Level camera facing east: east is the image centre, south is 90° to the right.
    const m = panoRotation(90);
    expect(sunInImage({ bearing: 90, altitude: 30 }, m)).toEqual({ azimuth: 0, elevation: 30 });
    expect(sunInImage({ bearing: 180, altitude: 10 }, m)).toEqual({ azimuth: 90, elevation: 10 });
    expect(sunInImage({ bearing: 270, altitude: 0 }, m).azimuth).toBe(180);
  });

  it('matches params exactly, so stored looks are found again', () => {
    const m = panoRotation(0);
    const a = lookParams(
      { ...DEFAULT_VIBE, preset: 'snow', light: 'custom' },
      { bearing: 200.4, altitude: 35.2 },
      m,
    );
    const b = lookParams(
      { ...DEFAULT_VIBE, preset: 'snow', light: 'custom' },
      { bearing: 199.8, altitude: 34.9 },
      m,
    );
    expect(sameParams(a, b)).toBe(true);
    // The backend echoes floats (e.g. 90.0 -> 90) and nulls; still the same look.
    expect(sameParams(a, JSON.parse(JSON.stringify(a)) as LookParams)).toBe(true);
    expect(sameParams(a, { ...a, preset: 'cyberpunk' })).toBe(false);
    // Hosted looks (Stage 5b) take no sun, and never match a local look.
    expect(a.sun).toBeNull();
    expect(a.engine).toBe('hosted');
    expect(sameParams(a, { ...a, engine: null })).toBe(false);
  });
});

const META = {
  panoId: 'p1',
  source: 'mapillary',
  lat: 60.17,
  lng: 24.95,
  heading: 0,
  capturedAt: '2024-05-05T12:00:00Z',
} as unknown as PanoMetadata;

function setup(stored: LookInfo[] = []) {
  const renders: Parameters<LooksView['render']>[0][] = [];
  const view: LooksView = { render: (s) => renders.push(s) };
  const display = vi.fn();
  const requestLook = vi.fn<BackendClient['requestLook']>(async () => ({
    status: 'queued',
    job: {
      id: 'j1',
      op: 'look',
      status: 'queued',
      progress: 0,
      message: '',
      result: null,
      error: null,
    },
  }));
  const done = (params: LookParams): LookInfo => ({
    panoId: 'p1',
    key: 'k'.repeat(40),
    url: '/panos/p1/looks/kkkk.jpg',
    params,
    label: 'Snow',
  });
  const backend = {
    baseUrl: 'http://backend',
    requestLook,
    listLooks: vi.fn(async () => stored),
    waitForJob: vi.fn(async () => done(requestLook.mock.calls[0]![1] as LookParams)),
    cancelJob: vi.fn(),
  } as unknown as BackendClient;
  const fetchImpl = vi.fn(async (url: string) =>
    url.endsWith('index.json?optional')
      ? new Response(JSON.stringify({ looks: stored }), { status: 200 })
      : new Response(new Blob(['jpg']), { status: 200 }),
  ) as unknown as typeof fetch;
  globalThis.createImageBitmap = vi.fn(async () => ({ close: vi.fn() }) as unknown as ImageBitmap);
  const looks = new LooksController(
    {
      backend: () => backend,
      image: async () => new Blob(['img']),
      preferStored: () => false,
      rotation: () => panoRotation(0),
      captureSun: () => ({ bearing: 180, altitude: 40 }),
      display,
      current: () => META,
      fetchImpl,
      store: null,
    },
    view,
  );
  looks.setOnline(true);
  return { looks, renders, display, requestLook, backend, done };
}

describe('LooksController', () => {
  it('makes a missing look for the current pano, uploading the image, then shows it', async () => {
    const { looks, display, requestLook, renders } = setup();
    looks.setVibe({ preset: 'snow', light: 'capture' });
    await vi.waitFor(() => expect(display).toHaveBeenCalledTimes(1));
    const [, params, image] = requestLook.mock.calls[0]!;
    expect((params as LookParams).preset).toBe('snow');
    expect((params as LookParams).sun).toBeNull();
    expect((params as LookParams).engine).toBe('hosted');
    expect(image).toBeInstanceOf(Blob);
    expect(renders.at(-1)!.status).toMatchObject({ kind: 'ready', showing: true });
  });

  it('finds a stored look without the backend and toggles before/after', async () => {
    const params = lookParams({ ...DEFAULT_VIBE, preset: 'snow' }, null, panoRotation(0));
    const { looks, display, requestLook, done } = setup([]);
    const stored = done(params);
    const withLook = setup([stored]);
    expect(findLook([stored], params)).toBe(stored);
    withLook.looks.setOnline(false);
    withLook.looks.setVibe({ preset: 'snow' });
    await vi.waitFor(() => expect(withLook.display).toHaveBeenCalledTimes(1));
    expect(withLook.requestLook).not.toHaveBeenCalled();
    expect(withLook.looks.isShowingLook('p1')).toBe(true);
    withLook.looks.setShowLook(false);
    await vi.waitFor(() => expect(withLook.display).toHaveBeenCalledTimes(2));
    // Before/after fades the look out over the photo (the photo is never replaced).
    expect(withLook.display.mock.calls[0]![2]).toBe(true);
    expect(withLook.display.mock.calls[1]![1]).toBeNull();
    expect(withLook.looks.isShowingLook('p1')).toBe(false);
    expect(display).not.toHaveBeenCalled();
    expect(requestLook).not.toHaveBeenCalled();
    expect(looks.active).toBe(false);
  });
});

describe('hosted looks (Stage 5b)', () => {
  it('says why a new look cannot be made, and makes none', async () => {
    const { looks, requestLook, renders } = setup();
    looks.setHosted(false);
    looks.setVibe({ preset: 'snow' });
    await vi.waitFor(() => expect(renders.at(-1)!.status.kind).toBe('missing'));
    expect(renders.at(-1)!.status).toMatchObject({ canGenerate: false });
    expect((renders.at(-1)!.status as { reason?: string }).reason).toMatch(/Cloudflare keys/);

    looks.setHosted(true, { neurons: 9990, daily: 10000 });
    expect(renders.at(-1)!.hosted.left).toBe(0);
    expect((renders.at(-1)!.status as { reason?: string }).reason).toMatch(/used up/);
    expect(requestLook).not.toHaveBeenCalled();

    looks.setHosted(true, { neurons: 1150, daily: 10000 });
    expect(renders.at(-1)!.hosted.left).toBe(76);
    expect(renders.at(-1)!.status).toMatchObject({ canGenerate: true });
  });
});

describe('look scope', () => {
  it('weather presets ask for regions, Cyberpunk for the whole picture', () => {
    const rot = panoRotation(0);
    expect(lookParams({ ...DEFAULT_VIBE, preset: 'snow' }, null, rot).scope).toBe('regions');
    expect(lookParams({ ...DEFAULT_VIBE, preset: 'cyberpunk' }, null, rot).scope).toBeNull();
    // No typed prompts since Stage 5b: an old saved prompt is ignored.
    expect(lookParams({ ...DEFAULT_VIBE, preset: 'snow', prompt: 'x' }, null, rot).prompt).toBe('');
  });

  it('a look made before scopes existed is not taken for a weather look', () => {
    const rot = panoRotation(0);
    const now = lookParams({ ...DEFAULT_VIBE, preset: 'snow' }, null, rot);
    const old = { ...now };
    delete old.scope;
    expect(sameParams(now, old)).toBe(false);
    const style = lookParams({ ...DEFAULT_VIBE, preset: 'cyberpunk' }, null, rot);
    const oldStyle = { ...style };
    delete oldStyle.scope;
    expect(sameParams(style, oldStyle)).toBe(true);
  });
});

describe('older weather looks', () => {
  it('stand in until the weather version is made', () => {
    const rot = panoRotation(0);
    const params = lookParams({ ...DEFAULT_VIBE, preset: 'snow' }, null, rot);
    const oldParams = { ...params, scope: null };
    const old = { key: 'old', params: oldParams } as unknown as LookInfo;
    const fresh = { key: 'new', params } as unknown as LookInfo;
    expect(findLookOrLegacy([old], params)).toEqual({ info: old, legacy: true });
    expect(findLookOrLegacy([old, fresh], params)).toEqual({ info: fresh, legacy: false });
    const style = lookParams({ ...DEFAULT_VIBE, preset: 'cyberpunk' }, null, rot);
    expect(findLookOrLegacy([old], style)).toBeNull();
  });
});
