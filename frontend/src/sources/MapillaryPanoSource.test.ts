import { describe, expect, it, vi } from 'vitest';
import { MissingTokenError } from '../core/errors';
import { fromEnu, toEnu } from '../core/geo';
import { MapillaryPanoSource } from './MapillaryPanoSource';
import type { MlyImage } from './mapillaryApi';

const origin = { lat: 60.16786, lng: 24.95529 };

function mly(id: string, east: number, north: number, t: number, seq = 'seq'): MlyImage {
  const p = fromEnu(origin, { x: east, y: north });
  return {
    id,
    computed_geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
    captured_at: t,
    computed_compass_angle: 90,
    sequence: seq,
    width: 4096,
    height: 2048,
    creator: { username: 'kino' },
    thumb_2048_url: `https://cdn/${id}/2048.jpg`,
    thumb_original_url: `https://cdn/${id}/orig.jpg`,
    is_pano: true,
  };
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('MapillaryPanoSource', () => {
  const images = [
    mly('a', 0, 0, 1000),
    mly('b', 8, 0, 2000),
    mly('c', 30, 0, 3000),
    { ...mly('flat', 1, 1, 0), width: 4000, height: 3000 },
  ];

  function source(): { src: MapillaryPanoSource; f: ReturnType<typeof vi.fn> } {
    const f = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('https://graph.mapillary.com/images?')) return json({ data: images });
      if (url.startsWith('https://cdn/')) return new Response(new Blob(['jpeg']), { status: 200 });
      return json({ error: { message: 'unexpected' } }, 404);
    });
    return { src: new MapillaryPanoSource('MLY|test', f as unknown as typeof fetch), f };
  }

  it('finds the nearest usable pano, skipping non-2:1 images', async () => {
    const { src } = source();
    const ref = await src.findNearest(
      ...(Object.values(fromEnu(origin, { x: 1.2, y: 1.2 })) as [number, number]),
      20,
    );
    expect(ref?.panoId).toBe('a'); // 'flat' is closer but not 2:1
  });

  it('returns null when nothing is within the radius', async () => {
    const { src } = source();
    const p = fromEnu(origin, { x: 500, y: 500 });
    expect(await src.findNearest(p.lat, p.lng, 20)).toBeNull();
  });

  it('builds metadata with links from cached neighbourhood data', async () => {
    const { src } = source();
    await src.findNearest(origin.lat, origin.lng, 20);
    const meta = await src.getMetadata('a');
    expect(meta.attribution).toBe('© kino / Mapillary, CC-BY-SA 4.0');
    const links = await src.getLinks('a');
    expect(links.map((l) => [l.panoId, l.kind])).toEqual([['b', 'sequence-next']]);
    expect((await src.getMetadata('a')).links).toEqual(links);
  });

  it('reuses one area query for links of nearby panos', async () => {
    const { src, f } = source();
    await src.findNearest(origin.lat, origin.lng, 20);
    await src.getLinks('a');
    await src.getLinks('b'); // 8 m away: inside the cached area (starts a prefetch ahead)
    const areaQueries = f.mock.calls.filter(([u]) => String(u).includes('/images?'));
    // findNearest + one shared area + the prefetch; b's links needed no query of their own.
    expect(areaQueries).toHaveLength(3);
  });

  it('prefetches the next area when the walk nears the edge of the loaded one', async () => {
    const walk = [0, 3, 7, 20, 30].map((x, i) => mly(`w${i}`, x, 0, 1000 + i, 'walk'));
    const bboxes: string[] = [];
    const f = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      bboxes.push(url.searchParams.get('bbox') ?? '');
      return json({ data: walk });
    });
    const src = new MapillaryPanoSource('MLY|test', f as unknown as typeof fetch);
    await src.findNearest(origin.lat, origin.lng, 10); // query 1 (nearest)
    await src.getLinks('w0'); // query 2: area centred on w0
    await src.getLinks('w1'); // 3 m from the centre: still close, no prefetch
    expect(bboxes).toHaveLength(2);
    await src.getLinks('w2'); // 7 m: prefetch an area centred well ahead (east)
    expect(bboxes).toHaveLength(3);
    const [west, , east] = bboxes[2]!.split(',').map(Number);
    const centre = toEnu(origin, { lat: origin.lat, lng: (west! + east!) / 2 });
    expect(centre.x).toBeCloseTo(31, 0); // 7 m + 24 m ahead
    await src.getLinks('w3'); // covered by the prefetched area: no new query
    await src.getLinks('w4');
    expect(bboxes).toHaveLength(3);
  });

  it('caches image blobs and shares concurrent downloads', async () => {
    const { src, f } = source();
    await src.findNearest(origin.lat, origin.lng, 20);
    await Promise.all([
      src.getEquirectBlob('a', { size: 'preview' }),
      src.getEquirectBlob('a', { size: 'preview' }),
    ]);
    await src.getEquirectBlob('a', { size: 'preview' });
    expect(f.mock.calls.filter(([u]) => String(u).includes('/a/2048.jpg'))).toHaveLength(1);
  });

  it('never leaks the token into URLs other than Mapillary API calls', async () => {
    const { src, f } = source();
    await src.findNearest(origin.lat, origin.lng, 20);
    await src.getEquirectBlob('a', { size: 'full' });
    for (const [u] of f.mock.calls) {
      if (String(u).startsWith('https://cdn/')) expect(String(u)).not.toContain('access_token');
    }
  });

  it('reports a missing or rejected token as MissingTokenError', async () => {
    await expect(new MapillaryPanoSource(null).findNearest(0, 0)).rejects.toBeInstanceOf(
      MissingTokenError,
    );
    const rejected = vi.fn(async () =>
      json({ error: { message: 'Invalid OAuth 2.0 Access Token', code: 190 } }, 400),
    );
    const src = new MapillaryPanoSource('MLY|bad', rejected as unknown as typeof fetch);
    await expect(src.findNearest(0, 0)).rejects.toBeInstanceOf(MissingTokenError);
    expect((await new MapillaryPanoSource(null).availability()).ok).toBe(false);
  });
});
