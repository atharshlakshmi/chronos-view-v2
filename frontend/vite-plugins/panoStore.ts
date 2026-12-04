/**
 * Dev-server plugin: a tiny file store for data/panos/<panoId>/{equirect.jpg,meta.json}.
 * Used by LocalPanoSource (read) and the Export button (write). Dev only: production
 * builds have no such endpoint, and the app falls back to browser downloads.
 *
 *   GET  /__chronos/panos                      -> { panos: meta[] }
 *   GET  /__chronos/panos/<id>/<file>          -> file (also depth.png / depth.json / rig.png / nadir.png, written
 *                                                by the backend; read-only here). With
 *                                                ?optional, a missing file is 204, not 404
 *                                                (probes don't spam the browser console).
 *   GET  /__chronos/panos/<id>/looks/<file>    -> looks written by the backend (index.json,
 *                                                <key>.jpg); read-only, ?optional as above
 *   PUT  /__chronos/panos/<id>/<file>          -> write (file: equirect.jpg | meta.json)
 */
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { Plugin } from 'vite';

export const PANO_ROUTE = '/__chronos/panos';
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const LOOK_RE = /^(index\.json|[0-9a-f]{40}\.jpg)$/;
const FILES: Record<string, string> = {
  'equirect.jpg': 'image/jpeg',
  'meta.json': 'application/json',
  'depth.png': 'image/png',
  'depth.json': 'application/json',
  'rig.png': 'image/png',
  'nadir.png': 'image/png',
  'nadir.json': 'application/json',
};
/** Files the browser may write (depth comes from the backend). */
const WRITABLE = new Set(['equirect.jpg', 'meta.json']);
const MAX_BODY = 200 * 1024 * 1024;

function send(res: ServerResponse, status: number, body: unknown, type = 'application/json'): void {
  res.statusCode = status;
  res.setHeader('content-type', type);
  // File contents go out as they are; only objects built here are JSON-encoded.
  res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new Error('Body too large');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/** Write atomically so a half-written file is never read back. */
async function writeAtomic(path: string, data: Buffer | string): Promise<void> {
  const tmp = `${path}.tmp-${process.pid}`;
  await writeFile(tmp, data);
  await rename(tmp, path);
}

/** Connect-style handler; `url` is relative to PANO_ROUTE. Exported for tests. */
export function createPanoStoreHandler(dataDir: string) {
  const panosDir = join(dataDir, 'panos');
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const [rawPath, query = ''] = (req.url ?? '/').split('?');
      const path = rawPath!.replace(/\/+$/, '');
      const optional = new URLSearchParams(query).has('optional');
      if (path === '' && req.method === 'GET') {
        let ids: string[] = [];
        try {
          ids = (await readdir(panosDir, { withFileTypes: true }))
            .filter((d) => d.isDirectory() && ID_RE.test(d.name))
            .map((d) => d.name);
        } catch {
          // no data/panos yet
        }
        const panos = [];
        for (const id of ids) {
          try {
            panos.push(JSON.parse(await readFile(join(panosDir, id, 'meta.json'), 'utf8')));
          } catch {
            // incomplete export; skip
          }
        }
        return send(res, 200, { panos });
      }
      const m = /^\/([^/]+)\/(?:(looks)\/)?([^/]+)$/.exec(path);
      const id = m?.[1];
      const isLook = m?.[2] === 'looks';
      const file = m?.[3];
      const okFile = isLook ? LOOK_RE.test(file ?? '') : !!file && file in FILES;
      if (!id || !file || !ID_RE.test(id) || !okFile) {
        return send(res, 400, { error: 'Bad pano id or file name' });
      }
      const target = isLook ? join(panosDir, id, 'looks', file) : join(panosDir, id, file);
      const type = isLook
        ? file.endsWith('.jpg')
          ? 'image/jpeg'
          : 'application/json'
        : FILES[file]!;
      if (req.method === 'GET') {
        try {
          return send(res, 200, await readFile(target), type);
        } catch {
          if (optional) {
            res.statusCode = 204;
            return void res.end();
          }
          return send(res, 404, { error: 'Not found' });
        }
      }
      if (req.method === 'PUT' && !isLook && WRITABLE.has(file)) {
        const body = await readBody(req);
        if (file === 'meta.json') {
          const meta = JSON.parse(body.toString('utf8')) as {
            panoId?: unknown;
            attribution?: unknown;
          };
          if (meta.panoId !== id)
            return send(res, 400, { error: 'meta.panoId does not match the URL' });
          // Licensing: never store a pano without its attribution.
          if (typeof meta.attribution !== 'string' || !meta.attribution) {
            return send(res, 400, { error: 'meta.attribution is required' });
          }
        } else if (body.length < 3 || body[0] !== 0xff || body[1] !== 0xd8) {
          return send(res, 400, { error: 'equirect.jpg must be a JPEG' });
        }
        await mkdir(join(panosDir, id), { recursive: true });
        await writeAtomic(
          target,
          file === 'meta.json' ? JSON.stringify(JSON.parse(body.toString()), null, 2) : body,
        );
        return send(res, 200, { ok: true, path: join('data', 'panos', id, file) });
      }
      return send(res, 405, { error: 'Method not allowed' });
    } catch (err) {
      return send(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  };
}

export const ROUTES_ROUTE = '/__chronos/routes';

/**
 * Read-only saved routes (data/routes/*.json, written by the backend), so the demo route and
 * its stored looks work with the backend offline.
 *   GET /__chronos/routes            -> { routes: route[] }
 *   GET /__chronos/routes/<id>.json  -> one route
 */
export function createRoutesHandler(dataDir: string) {
  const dir = join(dataDir, 'routes');
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
      const path = (req.url ?? '/').split('?')[0]!.replace(/\/+$/, '');
      if (path === '') {
        const routes = [];
        let names: string[] = [];
        try {
          names = (await readdir(dir)).filter((n) => /^[A-Za-z0-9_-]{1,64}\.json$/.test(n)).sort();
        } catch {
          // no data/routes yet
        }
        for (const n of names) {
          try {
            routes.push(JSON.parse(await readFile(join(dir, n), 'utf8')));
          } catch {
            // half-written or broken: skip
          }
        }
        return send(res, 200, { routes });
      }
      const m = /^\/([A-Za-z0-9_-]{1,64})\.json$/.exec(path);
      if (!m) return send(res, 400, { error: 'Bad route id' });
      try {
        return send(res, 200, await readFile(join(dir, `${m[1]}.json`)), 'application/json');
      } catch {
        return send(res, 404, { error: 'Not found' });
      }
    } catch (err) {
      return send(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  };
}

export function panoStorePlugin(dataDir: string): Plugin {
  return {
    name: 'chronos-pano-store',
    configureServer(server) {
      const handler = createPanoStoreHandler(dataDir);
      const routes = createRoutesHandler(dataDir);
      server.middlewares.use(PANO_ROUTE, (req, res) => void handler(req, res));
      server.middlewares.use(ROUTES_ROUTE, (req, res) => void routes(req, res));
    },
  };
}
