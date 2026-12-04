import { BackendOfflineError, NetworkError } from '../core/errors';
import { isAbortError } from '../core/http';

export interface Health {
  status: 'ok';
  device: string;
  torch: string | null;
  features?: { depth?: boolean; looks?: boolean; tours?: boolean; hostedLooks?: boolean };
  /** Stage 5b: Neurons used today (UTC) of the hosted model's free daily allowance. */
  quota?: { neurons: number; daily: number };
}

export type JobState = 'queued' | 'running' | 'done' | 'error' | 'cancelled';

export interface JobStatus<R = unknown> {
  id: string;
  op: string;
  status: JobState;
  progress: number;
  message: string;
  result: R | null;
  error: string | null;
}

export interface DepthInfo {
  panoId: string;
  /** Path on the backend, e.g. /panos/<id>/depth.png */
  url: string;
  width: number;
  height: number;
}

export type DepthRequest =
  | { status: 'done'; depth: DepthInfo }
  | { status: Exclude<JobState, 'done'>; job: JobStatus<DepthInfo> };

export interface LookSun {
  /** Image-frame longitude in degrees (0 = image centre column, positive to the right). */
  azimuth: number;
  elevation: number;
}

/** Mirrors backend/pipeline/stylize.py LookParams (the backend echoes it normalised). */
export interface LookParams {
  preset: string | null;
  prompt: string;
  seed: number;
  strength: number | null;
  sun: LookSun | null;
  steps: number;
  size: 'preview' | 'standard';
  /** "regions": a weather look that changes ground, roofs and sky more than facades. */
  scope?: 'regions' | null;
  /** Stage 5b: "hosted" = made by the image-edit model behind the free API (absent = local). */
  engine?: 'hosted' | null;
  /**
   * How the look was tied to others (set by the backend, never asked for by the app):
   * tours "shared"; walking (12-01) "neighbour" = made with a styled neighbour as reference,
   * "borrowed" = baked from styled neighbours without a model call.
   */
  consistency?: string | null;
  anchor?: string | null;
}

/** Where a pano sits (as the viewer places it) and, for a source, which of its looks. */
export interface LookPlace {
  panoId: string;
  lat: number;
  lng: number;
  heading: number;
  rotation: [number, number, number] | null;
  key?: string;
}

export interface LookInfo {
  panoId: string;
  key: string;
  /** Path on the backend, e.g. /panos/<id>/looks/<key>.jpg */
  url: string;
  params: LookParams;
  label: string;
  seconds?: number;
  createdAt?: number;
}

/** A stop of a saved route (data/routes/<id>.json); mirrors backend/api/tour_service.py. */
export interface TourStop {
  panoId: string;
  lat: number;
  lng: number;
  heading: number;
  rotation?: [number, number, number] | null;
  capturedAt?: string | number | null;
  attribution: string;
}

export interface TourVibe {
  preset: string | null;
  prompt: string;
  seed: number;
  size: LookParams['size'];
  /** One world sun for the whole route (compass bearing, degrees up), or none. */
  sun: { bearing: number; altitude: number } | null;
  engine?: 'hosted' | null;
}

export type Consistency = 'shared' | 'warp' | 'warp+colour' | null;

/** A look made for a whole route: which look key belongs to each stop. */
export interface RouteLook {
  id: string;
  label: string;
  vibe: TourVibe;
  consistency: Consistency;
  stops: Record<string, { key: string; url: string; warpError?: number; overlap?: number }>;
  meanWarpError: number | null;
}

export interface Route {
  id: string;
  name: string;
  stops: TourStop[];
  looks: RouteLook[];
}

export interface TourResult {
  stops?: RouteLook['stops'];
  failed?: Record<string, string>;
  lookId?: string;
  meanWarpError?: number | null;
}

export type LookRequest =
  | { status: 'done'; look: LookInfo }
  | { status: Exclude<JobState, 'done'>; job: JobStatus<LookInfo> };

/** The backend answered, but with an error status (e.g. 404: nothing stored for this pano). */
export class BackendHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'BackendHttpError';
  }
}

/**
 * Typed FastAPI client. Network failures become BackendOfflineError; callers must fail soft
 * (CLAUDE.md: the frontend never blocks on the backend).
 */
export class BackendClient {
  readonly baseUrl: string;

  constructor(
    baseUrl: string,
    private readonly fetchImpl: typeof fetch = (...a) => fetch(...a),
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
  }

  private async call(path: string, init: RequestInit = {}): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, init);
    } catch (err) {
      if (isAbortError(err)) throw err;
      throw new BackendOfflineError(`Backend unreachable at ${this.baseUrl}`, { cause: err });
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { detail?: unknown } | null;
      const detail = typeof body?.detail === 'string' ? body.detail : `HTTP ${res.status}`;
      throw new BackendHttpError(res.status, detail);
    }
    return res;
  }

  async health(timeoutMs = 2000): Promise<Health> {
    const res = await this.call('/health', { signal: AbortSignal.timeout(timeoutMs) }).catch(
      (err: unknown) => {
        throw err instanceof BackendOfflineError
          ? err
          : new BackendOfflineError(`Backend unreachable at ${this.baseUrl}`, { cause: err });
      },
    );
    return (await res.json()) as Health;
  }

  /** Ask for a pano's depth. Without `image` the backend uses its stored copy (404 if none). */
  async requestDepth(
    panoId: string,
    image: Blob | null,
    signal?: AbortSignal,
  ): Promise<DepthRequest> {
    const form = new FormData();
    form.set('panoId', panoId);
    if (image) form.set('image', image, 'equirect.jpg');
    const res = await this.call('/depth', { method: 'POST', body: form, signal });
    return (await res.json()) as DepthRequest;
  }

  /** Ask for a look. Without `image` the backend uses its stored copy (404 if none). */
  async requestLook(
    panoId: string,
    params: LookParams,
    image: Blob | null,
    signal?: AbortSignal,
    near?: { at: LookPlace; reference: LookPlace },
  ): Promise<LookRequest> {
    const form = new FormData();
    form.set('panoId', panoId);
    form.set('params', JSON.stringify(params));
    if (near) {
      form.set('at', JSON.stringify(near.at));
      form.set('reference', JSON.stringify(near.reference));
    }
    if (image) form.set('image', image, 'equirect.jpg');
    const res = await this.call('/looks', { method: 'POST', body: form, signal });
    return (await res.json()) as LookRequest;
  }

  /**
   * The street under the rider, from the neighbours' photos (backend api/neighbours.py
   * clean_nadir); resolves when nadir.png exists. 409 when the pano has no depth yet.
   */
  async cleanNadir(at: LookPlace, neighbours: LookPlace[], signal?: AbortSignal): Promise<void> {
    const form = new FormData();
    form.set('at', JSON.stringify(at));
    form.set('neighbours', JSON.stringify(neighbours));
    const res = await this.call('/nadir', { method: 'POST', body: form, signal });
    const body = (await res.json()) as { status: string; job?: JobStatus<unknown> };
    if (body.status !== 'done' && body.job)
      await this.waitForJob(body.job.id, { signal, intervalMs: 600 });
  }

  /** A look baked from styled neighbours (no model call); 409 when they can't make it. */
  async borrowLook(
    at: LookPlace,
    params: LookParams,
    sources: LookPlace[],
    signal?: AbortSignal,
  ): Promise<LookRequest> {
    const form = new FormData();
    form.set('at', JSON.stringify(at));
    form.set('params', JSON.stringify(params));
    form.set('sources', JSON.stringify(sources));
    const res = await this.call('/looks/borrow', { method: 'POST', body: form, signal });
    return (await res.json()) as LookRequest;
  }

  async listLooks(panoId: string, signal?: AbortSignal): Promise<LookInfo[]> {
    const res = await this.call(`/looks/${encodeURIComponent(panoId)}`, { signal });
    return ((await res.json()) as { looks: LookInfo[] }).looks;
  }

  async listRoutes(signal?: AbortSignal): Promise<{ id: string; name: string; stops: number }[]> {
    const res = await this.call('/routes', { signal });
    return (await res.json()) as { id: string; name: string; stops: number }[];
  }

  async getRoute(id: string, signal?: AbortSignal): Promise<Route> {
    const res = await this.call(`/routes/${encodeURIComponent(id)}`, { signal });
    return (await res.json()) as Route;
  }

  async saveRoute(route: Pick<Route, 'id' | 'name' | 'stops'>): Promise<Route> {
    const res = await this.call(`/routes/${encodeURIComponent(route.id)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: route.name, stops: route.stops }),
    });
    return (await res.json()) as Route;
  }

  /** Generate a vibe for a whole route; the job's result fills in stop by stop. */
  async startTour(
    route: Pick<Route, 'id' | 'name' | 'stops'>,
    vibe: TourVibe,
    consistency: Consistency,
  ): Promise<JobStatus<TourResult>> {
    const res = await this.call('/tours', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ route, vibe, consistency }),
    });
    return ((await res.json()) as { job: JobStatus<TourResult> }).job;
  }

  async job<R>(id: string, signal?: AbortSignal): Promise<JobStatus<R>> {
    const res = await this.call(`/jobs/${encodeURIComponent(id)}`, { signal });
    return (await res.json()) as JobStatus<R>;
  }

  async cancelJob(id: string): Promise<void> {
    await this.call(`/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' }).catch(
      () => undefined,
    );
  }

  /** Poll until the job finishes; resolves with its result, rejects on error/cancel. */
  async waitForJob<R>(
    id: string,
    opts: {
      signal?: AbortSignal;
      intervalMs?: number;
      onProgress?: (j: JobStatus<R>) => void;
    } = {},
  ): Promise<R> {
    for (;;) {
      const j = await this.job<R>(id, opts.signal);
      opts.onProgress?.(j);
      if (j.status === 'done') return j.result as R;
      if (j.status === 'error' || j.status === 'cancelled') {
        throw new NetworkError(`Backend job ${j.op} ${j.status}: ${j.error ?? ''}`.trim());
      }
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, opts.intervalMs ?? 400);
        opts.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(t);
            reject(opts.signal!.reason);
          },
          { once: true },
        );
      });
    }
  }

  /** Bytes of a file that may not exist (the backend answers 204 instead of 404). */
  async optionalBytes(path: string, signal?: AbortSignal): Promise<ArrayBuffer | null> {
    const sep = path.includes('?') ? '&' : '?';
    const res = await this.call(`${path}${sep}optional=1`, { signal });
    return res.status === 204 ? null : res.arrayBuffer();
  }

  /** Raw bytes of a backend file, e.g. /panos/<id>/depth.png. */
  async bytes(path: string, signal?: AbortSignal): Promise<ArrayBuffer> {
    const res = await this.call(path, { signal });
    return res.arrayBuffer();
  }
}

/** GET /health with a short timeout. Throws BackendOfflineError; callers must fail soft. */
export function fetchHealth(baseUrl: string, timeoutMs = 2000): Promise<Health> {
  return new BackendClient(baseUrl).health(timeoutMs);
}
