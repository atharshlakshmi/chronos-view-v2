import { describe, expect, it, vi } from 'vitest';
import type { BackendClient } from '../backend/client';
import type { PanoMetadata } from '../core/types';
import { NADIR_VERSION, NadirPatches } from './nadirPatches';

const meta = (panoId: string, eastM = 0): PanoMetadata =>
  ({
    panoId,
    lat: 60.17,
    lng: 24.95 + eastM / 55_500,
    heading: 0,
    links: [],
  }) as unknown as PanoMetadata;

function setup(stored: Set<string>, version = NADIR_VERSION, rejected?: string) {
  globalThis.createImageBitmap = vi.fn(async () => ({ close: vi.fn() }) as unknown as ImageBitmap);
  const fetchImpl = vi.fn(async (url: string) => {
    const [, id = '', ext] = /panos\/([^/]+)\/nadir\.(png|json)/.exec(url) ?? [];
    if (!stored.has(id)) return new Response(null, { status: 204 });
    return ext === 'json'
      ? new Response(JSON.stringify({ version, rejected }), { status: 200 })
      : new Response(new Blob(['png']), { status: 200, headers: { 'content-type': 'image/png' } });
  }) as unknown as typeof fetch;
  const cleanNadir = vi.fn<BackendClient['cleanNadir']>(async (at) => void stored.add(at.panoId));
  const backend = {
    cleanNadir,
    optionalBytes: vi.fn(async () => null),
  } as unknown as BackendClient;
  return { patches: new NadirPatches({ backend: () => backend, fetchImpl }), cleanNadir };
}

describe('NadirPatches', () => {
  it('loads a stored patch and makes a missing one from the neighbours nearby', async () => {
    const { patches, cleanNadir } = setup(new Set(['a']));
    expect(await patches.get('a')).not.toBeNull();
    expect(await patches.get('b')).toBeNull();
    const made = await patches.ensure(meta('b'), [meta('a', 3), meta('far', 200)]);
    expect(made).not.toBeNull();
    const [at, near] = cleanNadir.mock.calls[0]!;
    expect(at.panoId).toBe('b');
    expect(near.map((n) => n.panoId)).toEqual(['a']); // the far one can't see this ground
    await patches.ensure(meta('a'), []);
    expect(cleanNadir).toHaveBeenCalledTimes(1); // stored: nothing to make
  });

  it('ignores a stored patch from an older version, so the backend remakes it', async () => {
    const { patches, cleanNadir } = setup(new Set(['a']), 'nadir-v1');
    expect(await patches.get('a')).toBeNull();
    await patches.ensure(meta('a'), []);
    expect(cleanNadir).toHaveBeenCalledTimes(1);
  });

  it('a rejected patch shows nothing (the viewer blurs) and is not asked for again', async () => {
    const { patches, cleanNadir } = setup(new Set(['a']), NADIR_VERSION, 'no rider found');
    expect(await patches.get('a')).toBeNull();
    expect(await patches.ensure(meta('a'), [])).toBeNull();
    await patches.ensure(meta('a'), []);
    expect(cleanNadir).toHaveBeenCalledTimes(1);
  });

  it('takes neighbours from the same capture run only', async () => {
    const { patches, cleanNadir } = setup(new Set());
    const run = (id: string, seq: string, east = 0): PanoMetadata => ({
      ...meta(id, east),
      sequenceId: seq,
    });
    await patches.ensure(run('b', 's1'), [run('a', 's1', 3), run('other', 's2', 2)]);
    expect(cleanNadir.mock.calls[0]![1].map((n) => n.panoId)).toEqual(['a']);
  });

  it('fails soft when the backend refuses (no depth yet: asked again later)', async () => {
    const { patches, cleanNadir } = setup(new Set());
    cleanNadir.mockRejectedValueOnce(Object.assign(new Error('no depth'), { status: 409 }));
    expect(await patches.ensure(meta('c'), [])).toBeNull();
    await patches.ensure(meta('c'), []);
    expect(cleanNadir).toHaveBeenCalledTimes(2);
  });
});
