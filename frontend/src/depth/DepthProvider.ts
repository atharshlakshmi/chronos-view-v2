import { BackendHttpError, type BackendClient, type DepthInfo } from '../backend/client';
import type { DepthMap } from '../core/depthMap';
import { isAbortError } from '../core/http';
import { Lru } from '../core/lru';
import { createDepthDecoder, type DepthDecoder } from './decodeAsync';

/** Served read-only by the Vite dev plugin, so stored depth works with the backend offline. */
const LOCAL_ROUTE = '/__chronos/panos';
const RETRY_AFTER_FAIL_MS = 60_000;
/**
 * Backend jobs wait until the user has stood still this long. The depth model runs on the
 * same GPU as the browser, and a job running mid-walk drops frames (measured: up to 100 ms).
 */
export const IDLE_BEFORE_COMPUTE_MS = 1200;

export type DepthState =
  | { kind: 'ready'; from: 'disk' | 'backend' }
  | { kind: 'computing'; progress: number; message: string }
  | { kind: 'missing'; reason: string };

export interface EnsureOptions {
  /** Start a backend job if no stored depth exists (otherwise only look it up). */
  compute: boolean;
  /** The pano's image, uploaded only if the backend has no stored copy. */
  image: () => Promise<Blob | null>;
  /** Try the backend's stored equirect first (Local panos: avoids uploading 8K images). */
  preferStored?: boolean;
}

type Listener = (panoId: string, state: DepthState, map?: DepthMap) => void;

/**
 * Depth maps for panos: the dev-server copy in data/panos/<id>/depth.png first, then the
 * backend's cache, then a backend job. Fails soft: with no backend, panos simply have no
 * depth and walking falls back to the proxy warp. Jobs are started one at a time, in the
 * order asked for (the current pano first, then its neighbours), and only while the user
 * isn't walking (see IDLE_BEFORE_COMPUTE_MS).
 */
export class DepthProvider {
  private readonly maps = new Lru<string, DepthMap>(16);
  private readonly states = new Map<string, DepthState>();
  private readonly inflight = new Map<string, Promise<DepthMap | null>>();
  private readonly failedAt = new Map<string, number>();
  private readonly listeners = new Set<Listener>();
  private chain: Promise<unknown> = Promise.resolve();
  private walking = false;
  private idleSince = 0;

  constructor(
    private readonly backend: () => BackendClient | null,
    private readonly fetchImpl: typeof fetch = (...a) => fetch(...a),
    private readonly decode: DepthDecoder = createDepthDecoder(),
    private readonly idleMs = IDLE_BEFORE_COMPUTE_MS,
  ) {}

  /** Tell the provider whether the user is walking; backend jobs wait for a pause. */
  setWalking(walking: boolean): void {
    if (this.walking && !walking) this.idleSince = Date.now();
    this.walking = walking;
  }

  private async waitUntilIdle(): Promise<void> {
    while (this.walking || Date.now() - this.idleSince < this.idleMs) {
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  get(panoId: string): DepthMap | undefined {
    return this.maps.get(panoId);
  }

  state(panoId: string): DepthState | undefined {
    return this.states.get(panoId);
  }

  onChange(cb: Listener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** Forget recent failures (e.g. the backend just came back online). */
  resetFailures(): void {
    this.failedAt.clear();
  }

  ensure(panoId: string, opts: EnsureOptions): Promise<DepthMap | null> {
    const have = this.maps.get(panoId);
    if (have) return Promise.resolve(have);
    const running = this.inflight.get(panoId);
    if (running) return running;
    const failed = this.failedAt.get(panoId);
    if (failed !== undefined && Date.now() - failed < RETRY_AFTER_FAIL_MS) {
      return Promise.resolve(null);
    }
    const p = this.load(panoId, opts)
      .catch((err: unknown) => {
        this.failedAt.set(panoId, Date.now());
        this.emit(panoId, { kind: 'missing', reason: describe(err) });
        return null;
      })
      .finally(() => this.inflight.delete(panoId));
    this.inflight.set(panoId, p);
    return p;
  }

  private emit(panoId: string, state: DepthState, map?: DepthMap): void {
    this.states.set(panoId, state);
    if (this.states.size > 200) this.states.delete(this.states.keys().next().value!);
    for (const l of this.listeners) l(panoId, state, map);
  }

  private done(panoId: string, map: DepthMap, from: 'disk' | 'backend'): DepthMap {
    this.maps.set(panoId, map);
    this.failedAt.delete(panoId);
    this.emit(panoId, { kind: 'ready', from }, map);
    return map;
  }

  private async load(panoId: string, opts: EnsureOptions): Promise<DepthMap | null> {
    const disk = await this.fromDisk(panoId);
    if (disk) return this.done(panoId, await this.withRig(panoId, disk), 'disk');

    const backend = this.backend();
    if (!backend) {
      this.emit(panoId, { kind: 'missing', reason: 'backend offline' });
      return null;
    }
    const stored = await backend.optionalBytes(`/panos/${encodeURIComponent(panoId)}/depth.png`);
    if (stored) {
      return this.done(panoId, await this.withRig(panoId, await this.decode(stored)), 'backend');
    }
    if (!opts.compute) {
      this.emit(panoId, { kind: 'missing', reason: 'not computed yet' });
      return null;
    }
    // One job at a time, in request order.
    const run = this.chain.then(() => this.compute(backend, panoId, opts));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async compute(
    backend: BackendClient,
    panoId: string,
    opts: EnsureOptions,
  ): Promise<DepthMap> {
    this.emit(panoId, { kind: 'computing', progress: 0, message: 'queued' });
    await this.waitUntilIdle();
    let req = opts.preferStored
      ? await backend.requestDepth(panoId, null).catch((err: unknown) => {
          if (err instanceof BackendHttpError && err.status === 404) return null;
          throw err;
        })
      : null;
    if (!req) {
      const image = await opts.image();
      if (!image) throw new Error('no image to upload');
      req = await backend.requestDepth(panoId, image);
    }
    const info =
      req.status === 'done'
        ? req.depth
        : await backend.waitForJob<DepthInfo>(req.job.id, {
            onProgress: (j) =>
              this.emit(panoId, {
                kind: 'computing',
                progress: j.progress,
                message: j.status === 'queued' ? 'queued' : j.message,
              }),
          });
    if (!info) throw new Error('backend returned no depth');
    const map = await this.decode(await backend.bytes(info.url));
    return this.done(panoId, await this.withRig(panoId, map), 'backend');
  }

  /** Attach the camera rig mask (dev store first, then the backend); optional, fails soft. */
  private async withRig(panoId: string, map: DepthMap): Promise<DepthMap> {
    if (typeof createImageBitmap !== 'function') return map;
    const id = encodeURIComponent(panoId);
    try {
      let bytes: ArrayBuffer | null = null;
      const res = await this.fetchImpl(`${LOCAL_ROUTE}/${id}/rig.png?optional`).catch(() => null);
      if (res?.status === 200 && (res.headers.get('content-type') ?? '').includes('png')) {
        bytes = await res.arrayBuffer();
      }
      bytes ??= (await this.backend()?.optionalBytes(`/panos/${id}/rig.png`)) ?? null;
      if (bytes) {
        map.rig = await createImageBitmap(new Blob([bytes], { type: 'image/png' }), {
          colorSpaceConversion: 'none',
          premultiplyAlpha: 'none',
        });
      }
    } catch {
      // No mask: the viewer falls back to fading the bottom of each pano.
    }
    return map;
  }

  private async fromDisk(panoId: string): Promise<DepthMap | null> {
    try {
      const res = await this.fetchImpl(
        `${LOCAL_ROUTE}/${encodeURIComponent(panoId)}/depth.png?optional`,
      );
      // 204 = not on disk; anything but a PNG means no dev server behind this route.
      if (res.status !== 200 || !(res.headers.get('content-type') ?? '').includes('png'))
        return null;
      return await this.decode(await res.arrayBuffer());
    } catch {
      return null; // no dev server (production build) or unreadable file
    }
  }
}

function describe(err: unknown): string {
  if (isAbortError(err)) return 'cancelled';
  if (err instanceof BackendHttpError) return `backend: ${err.message}`;
  if (err instanceof Error) return err.message;
  return String(err);
}
