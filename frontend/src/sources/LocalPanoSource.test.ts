import { describe, expect, it, vi } from 'vitest';
import { fromEnu } from '../core/geo';
import { toStoredMeta } from './exportPano';
import { LocalPanoSource, type StoredMeta } from './LocalPanoSource';

const origin = { lat: 60.16786, lng: 24.95529 };

function stored(id: string, east: number, t: string): StoredMeta {
  const p = fromEnu(origin, { x: east, y: 0 });
  return toStoredMeta(
    {
      panoId: id,
      source: 'mapillary',
      ...p,
      heading: 90,
      capturedAt: t,
      sequenceId: 'seq',
      links: [{ panoId: 'not-exported', heading: 0, distanceM: 5, kind: 'nearby' }],
      attribution: '© kino / Mapillary, CC-BY-SA 4.0',
      license: 'CC-BY-SA 4.0',
    },
    new Date('2026-11-20T00:00:00Z'),
  );
}

describe('LocalPanoSource', () => {
  const metas = [stored('a', 0, '2026-05-05T12:14:00Z'), stored('b', 7, '2026-05-05T12:14:01Z')];
  const f = vi.fn(async () => new Response(JSON.stringify({ panos: metas })));
  const src = new LocalPanoSource(f as unknown as typeof fetch);

  it('finds the nearest exported pano', async () => {
    const p = fromEnu(origin, { x: 6, y: 1 });
    expect((await src.findNearest(p.lat, p.lng))?.panoId).toBe('b');
  });

  it('rebuilds links over exported panos only and marks the source local', async () => {
    const meta = await src.getMetadata('a');
    expect(meta.source).toBe('local');
    expect(meta.attribution).toContain('CC-BY-SA 4.0');
    expect(meta.links.map((l) => l.panoId)).toEqual(['b']);
  });

  it('records where an export came from', () => {
    expect(metas[0]).toMatchObject({ origin: 'mapillary', exportedAt: '2026-11-20T00:00:00.000Z' });
  });

  it('is unavailable without the dev server', async () => {
    const offline = new LocalPanoSource(
      (async () => new Response('<html>', { status: 404 })) as unknown as typeof fetch,
    );
    expect((await offline.availability()).ok).toBe(false);
  });
});
