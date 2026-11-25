import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPanoStoreHandler, createRoutesHandler, PANO_ROUTE, ROUTES_ROUTE } from './panoStore';

let dir: string;
let server: Server;
let base: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'chronos-'));
  const handler = createPanoStoreHandler(dir);
  const routes = createRoutesHandler(dir);
  server = createServer((req, res) => {
    // Mimic connect's mount-path stripping.
    if (req.url!.startsWith(ROUTES_ROUTE)) {
      req.url = req.url!.slice(ROUTES_ROUTE.length) || '/';
      return void routes(req, res);
    }
    req.url = req.url!.slice(PANO_ROUTE.length) || '/';
    void handler(req, res);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${PANO_ROUTE}`;
});

afterAll(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const META = { panoId: 'abc123', attribution: '© x / Mapillary, CC-BY-SA 4.0', lat: 1, lng: 2 };

describe('pano store dev plugin', () => {
  it('lists nothing when empty', async () => {
    expect(await (await fetch(base)).json()).toEqual({ panos: [] });
  });

  it('round-trips an export', async () => {
    expect((await fetch(`${base}/abc123/equirect.jpg`, { method: 'PUT', body: JPEG })).status).toBe(
      200,
    );
    expect(
      (await fetch(`${base}/abc123/meta.json`, { method: 'PUT', body: JSON.stringify(META) }))
        .status,
    ).toBe(200);
    expect(await (await fetch(base)).json()).toEqual({ panos: [META] });
    const img = new Uint8Array(await (await fetch(`${base}/abc123/equirect.jpg`)).arrayBuffer());
    expect([...img]).toEqual([...JPEG]);
    expect(JSON.parse(await readFile(join(dir, 'panos/abc123/meta.json'), 'utf8'))).toEqual(META);
  });

  it('rejects path traversal and unknown files', async () => {
    for (const path of ['/..%2F..%2Fetc/meta.json', '/abc123/evil.sh', '/a.b/meta.json']) {
      expect((await fetch(`${base}${path}`, { method: 'PUT', body: '{}' })).status).toBe(400);
    }
  });

  it('requires matching id and attribution in meta.json, and a real JPEG', async () => {
    const put = (file: string, body: string | Uint8Array) =>
      fetch(`${base}/zzz/${file}`, { method: 'PUT', body });
    expect((await put('meta.json', JSON.stringify({ ...META }))).status).toBe(400); // id mismatch
    expect((await put('meta.json', JSON.stringify({ panoId: 'zzz' }))).status).toBe(400); // no attribution
    expect((await put('equirect.jpg', 'not a jpeg')).status).toBe(400);
  });

  it('serves backend depth files read-only', async () => {
    expect((await fetch(`${base}/abc123/depth.png`)).status).toBe(404);
    expect((await fetch(`${base}/abc123/depth.png?optional`)).status).toBe(204);
    await mkdir(join(dir, 'panos/abc123'), { recursive: true });
    await writeFile(join(dir, 'panos/abc123/depth.png'), new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    const res = await fetch(`${base}/abc123/depth.png`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect((await fetch(`${base}/abc123/depth.png`, { method: 'PUT', body: JPEG })).status).toBe(
      405,
    );
  });

  it('serves backend looks read-only', async () => {
    const key = 'a'.repeat(40);
    expect((await fetch(`${base}/abc123/looks/index.json?optional`)).status).toBe(204);
    await mkdir(join(dir, 'panos/abc123/looks'), { recursive: true });
    await writeFile(join(dir, 'panos/abc123/looks/index.json'), '{"looks":[]}');
    await writeFile(join(dir, `panos/abc123/looks/${key}.jpg`), JPEG);
    const index = await fetch(`${base}/abc123/looks/index.json`);
    expect(index.headers.get('content-type')).toBe('application/json');
    expect(await index.json()).toEqual({ looks: [] });
    const img = await fetch(`${base}/abc123/looks/${key}.jpg`);
    expect(img.status).toBe(200);
    expect(img.headers.get('content-type')).toBe('image/jpeg');
    expect((await fetch(`${base}/abc123/looks/meta.json`)).status).toBe(400);
    expect(
      (await fetch(`${base}/abc123/looks/${key}.jpg`, { method: 'PUT', body: JPEG })).status,
    ).toBe(405);
  });

  it('lists and serves saved routes read-only', async () => {
    const root = base.replace(PANO_ROUTE, ROUTES_ROUTE);
    expect(await (await fetch(root)).json()).toEqual({ routes: [] });
    await mkdir(join(dir, 'routes'), { recursive: true });
    await writeFile(join(dir, 'routes/demo.json'), '{"id":"demo","stops":[],"looks":[]}');
    const listed = (await (await fetch(root)).json()) as { routes: { id: string }[] };
    expect(listed.routes[0]!.id).toBe('demo');
    expect(((await (await fetch(`${root}/demo.json`)).json()) as { id: string }).id).toBe('demo');
    expect((await fetch(`${root}/../x.json`)).status).not.toBe(200);
    expect((await fetch(`${root}/demo.json`, { method: 'PUT', body: '{}' })).status).toBe(405);
  });
});
