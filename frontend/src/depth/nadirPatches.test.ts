import { describe, expect, it, vi } from 'vitest';
import type { BackendClient } from '../backend/client';
import type { PanoMetadata } from '../core/types';
import { NadirPatches } from './nadirPatches';

const meta = (panoId: string, eastM = 0): PanoMetadata =>
  ({
    panoId,
    lat: 60.17,
    lng: 24.95 + eastM / 55_500,
    heading: 0,
    links: [],
  }) as unknown as PanoMetadata;

function setup(stored: Set<string>) {
  globalThis.createImageBitmap = vi.fn(async () => ({ close: vi.fn() }) as unknown as ImageBitmap);
  const fetchImpl = vi.fn(async (url: string) => {
    const id = /panos\/([^/]+)\/nadir\.png/.exec(url)?.[1] ?? '';
    return stored.has(id)
      ? new Response(new Blob(['png']), { status: 200, headers: { 'content-type': 'image/png' } })
      : new Response(null, { status: 204 });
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

  it('fails soft when the backend refuses (no depth yet: asked again later)', async () => {
    const { patches, cleanNadir } = setup(new Set());
    cleanNadir.mockRejectedValueOnce(Object.assign(new Error('no depth'), { status: 409 }));
    expect(await patches.ensure(meta('c'), [])).toBeNull();
    await patches.ensure(meta('c'), []);
    expect(cleanNadir).toHaveBeenCalledTimes(2);
  });
});
