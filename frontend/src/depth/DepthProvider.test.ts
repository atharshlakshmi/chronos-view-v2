import { encode } from 'fast-png';
import { describe, expect, it, vi } from 'vitest';
import { BackendClient } from '../backend/client';
import { DepthProvider, type DepthState } from './DepthProvider';

const PNG = encode({
  width: 2,
  height: 1,
  data: new Uint16Array([150, 300]),
  depth: 16,
  channels: 1,
});

function png(): Response {
  return new Response(PNG.slice(), { status: 200, headers: { 'content-type': 'image/png' } });
}
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
const notFound = (): Response => json({ detail: 'Not found' }, 404);

/** A fake backend: depth is computed by a job that finishes on the second poll. */
function fakeBackend(opts: { stored?: boolean; hasImage?: boolean } = {}) {
  const calls: string[] = [];
  let polls = 0;
  let computed = !!opts.stored;
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace('http://be', '');
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${url}`);
    if (url === '/panos/p1/depth.png') return computed ? png() : notFound();
    if (url === '/panos/p1/depth.png?optional=1') {
      return computed ? png() : new Response(null, { status: 204 });
    }
    if (url === '/depth' && method === 'POST') {
      const form = init!.body as FormData;
      if (!form.get('image') && !opts.hasImage) return json({ detail: 'No image' }, 404);
      return json({ status: 'queued', job: { id: 'j1', status: 'queued', progress: 0 } }, 202);
    }
    if (url === '/jobs/j1') {
      polls++;
      if (polls < 2)
        return json({ id: 'j1', op: 'depth', status: 'running', progress: 0.5, message: 'x' });
      computed = true;
      return json({
        id: 'j1',
        op: 'depth',
        status: 'done',
        progress: 1,
        message: 'done',
        result: { url: '/panos/p1/depth.png' },
      });
    }
    return notFound();
  });
  return { client: new BackendClient('http://be', fetchImpl as typeof fetch), calls };
}

const noDisk = vi.fn(async () => new Response('', { status: 404 }));
const image = () => Promise.resolve(new Blob(['jpeg']));

describe('DepthProvider', () => {
  it('prefers the dev-server copy on disk (works with no backend)', async () => {
    const disk = vi.fn(async () => png());
    const p = new DepthProvider(() => null, disk as typeof fetch);
    const map = await p.ensure('p1', { compute: true, image });
    expect(map?.data[1]).toBeCloseTo(3);
    expect(p.state('p1')).toEqual({ kind: 'ready', from: 'disk' });
    expect(p.get('p1')).toBe(map);
  });

  it('fails soft when there is no depth and no backend', async () => {
    const p = new DepthProvider(() => null, noDisk as typeof fetch);
    expect(await p.ensure('p1', { compute: true, image })).toBeNull();
    expect(p.state('p1')).toEqual({ kind: 'missing', reason: 'backend offline' });
  });

  it('uses the backend cache before computing', async () => {
    const be = fakeBackend({ stored: true });
    const p = new DepthProvider(() => be.client, noDisk as typeof fetch);
    expect(await p.ensure('p1', { compute: true, image })).not.toBeNull();
    expect(be.calls).toEqual(['GET /panos/p1/depth.png?optional=1']);
  });

  it('uploads the image, follows the job and reports progress', async () => {
    const be = fakeBackend();
    const p = new DepthProvider(() => be.client, noDisk as typeof fetch);
    const states: DepthState[] = [];
    p.onChange((_, s) => states.push(s));
    const map = await p.ensure('p1', { compute: true, image });
    expect(map?.data[0]).toBeCloseTo(1.5);
    expect(states.map((s) => s.kind)).toEqual(['computing', 'computing', 'computing', 'ready']);
    expect(be.calls.filter((c) => c.startsWith('POST'))).toEqual(['POST /depth']);
  }, 5000);

  it('Local panos first ask the backend to use its stored copy, then upload', async () => {
    const be = fakeBackend();
    const p = new DepthProvider(() => be.client, noDisk as typeof fetch);
    const img = vi.fn(image);
    await p.ensure('p1', { compute: true, image: img, preferStored: true });
    expect(be.calls.filter((c) => c.startsWith('POST'))).toEqual(['POST /depth', 'POST /depth']);
    expect(img).toHaveBeenCalledTimes(1);
  }, 5000);

  it('shares concurrent requests and backs off after a failure', async () => {
    const be = fakeBackend();
    const p = new DepthProvider(() => be.client, noDisk as typeof fetch);
    const noImage = () => Promise.resolve(null);
    const [a, b] = await Promise.all([
      p.ensure('p1', { compute: true, image: noImage }),
      p.ensure('p1', { compute: true, image: noImage }),
    ]);
    expect(a).toBeNull();
    expect(b).toBeNull();
    expect(p.state('p1')?.kind).toBe('missing');
    const before = be.calls.length;
    expect(await p.ensure('p1', { compute: true, image })).toBeNull(); // within the back-off
    expect(be.calls.length).toBe(before);
    p.resetFailures();
    expect(await p.ensure('p1', { compute: true, image })).not.toBeNull();
  }, 5000);

  it('holds backend jobs while the user walks, then starts them after a pause', async () => {
    const be = fakeBackend();
    const p = new DepthProvider(() => be.client, noDisk as typeof fetch, undefined, 300);
    p.setWalking(true);
    const done = p.ensure('p1', { compute: true, image });
    await new Promise((r) => setTimeout(r, 400));
    expect(be.calls.filter((c) => c.startsWith('POST'))).toEqual([]); // still walking
    expect(p.state('p1')).toMatchObject({ kind: 'computing', message: 'queued' });
    const stoppedAt = Date.now();
    p.setWalking(false);
    expect(await done).not.toBeNull();
    expect(Date.now() - stoppedAt).toBeGreaterThanOrEqual(280); // waited for the pause
    expect(be.calls.filter((c) => c.startsWith('POST'))).toEqual(['POST /depth']);
  }, 5000);

  it('never holds back depth that is already stored', async () => {
    const disk = vi.fn(async () => png());
    const p = new DepthProvider(() => null, disk as typeof fetch, undefined, 60_000);
    p.setWalking(true);
    expect(await p.ensure('p1', { compute: true, image })).not.toBeNull();
  });
});
