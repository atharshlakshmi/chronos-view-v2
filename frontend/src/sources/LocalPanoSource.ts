import { NetworkError, NoImageryError } from '../core/errors';
import { haversineM } from '../core/geo';
import type { HistoricalCapture, PanoLink, PanoMetadata, PanoRef } from '../core/types';
import { decodeEquirect } from './decode';
import { capturesByYear } from './history';
import { buildLinks, type LinkCandidate } from './links';
import type { EquirectOptions, PanoSource, SourceAvailability } from './PanoSource';

/** Served by the Vite dev plugin (frontend/vite-plugins/panoStore.ts). */
export const LOCAL_PANO_ROUTE = '/__chronos/panos';

/** What Export writes to data/panos/<id>/meta.json. */
export interface StoredMeta extends PanoMetadata {
  /** Where the pano originally came from (e.g. 'mapillary'). */
  origin: string;
  exportedAt: string;
}

/** Panos previously exported to data/panos/, readable fully offline. */
export class LocalPanoSource implements PanoSource {
  readonly name = 'local' as const;
  readonly label = 'Local';
  readonly hasPreview = false;

  private metas: Map<string, StoredMeta> | null = null;

  constructor(private readonly fetchImpl: typeof fetch = (...a) => fetch(...a)) {}

  /** Re-read the list from disk (e.g. after an export). */
  async refresh(): Promise<StoredMeta[]> {
    this.metas = null;
    return this.list();
  }

  async list(signal?: AbortSignal): Promise<StoredMeta[]> {
    if (!this.metas) {
      let res: Response;
      try {
        res = await this.fetchImpl(LOCAL_PANO_ROUTE, { signal });
      } catch (err) {
        throw new NetworkError('Local pano store unreachable', { cause: err });
      }
      const body = res.ok
        ? ((await res.json().catch(() => null)) as { panos?: StoredMeta[] } | null)
        : null;
      if (!body?.panos)
        throw new NetworkError('Local pano store needs the Vite dev server (npm run dev).');
      this.metas = new Map(body.panos.map((m) => [m.panoId, m]));
    }
    return [...this.metas.values()];
  }

  async availability(): Promise<SourceAvailability> {
    try {
      const n = (await this.list()).length;
      return n > 0
        ? { ok: true }
        : { ok: false, reason: 'No exported panos yet: use Export on a Mapillary pano.' };
    } catch (err) {
      return { ok: false, reason: err instanceof Error ? err.message : String(err) };
    }
  }

  async findNearest(
    lat: number,
    lng: number,
    radiusM = 100,
    signal?: AbortSignal,
  ): Promise<PanoRef | null> {
    let best: { m: StoredMeta; d: number } | null = null;
    for (const m of await this.list(signal)) {
      const d = haversineM({ lat, lng }, m);
      if (d <= radiusM && (!best || d < best.d)) best = { m, d };
    }
    return best
      ? { panoId: best.m.panoId, source: 'local', lat: best.m.lat, lng: best.m.lng }
      : null;
  }

  async getMetadata(panoId: string, signal?: AbortSignal): Promise<PanoMetadata> {
    const all = await this.list(signal);
    const m = this.metas?.get(panoId);
    if (!m) throw new NoImageryError(`Pano ${panoId} is not in data/panos/`);
    // Links are rebuilt over what is on disk, so every arrow works offline.
    const links = buildLinks(toCandidate(m), all.map(toCandidate));
    return { ...m, source: 'local', links };
  }

  async getLinks(panoId: string, signal?: AbortSignal): Promise<PanoLink[]> {
    return (await this.getMetadata(panoId, signal)).links;
  }

  async getHistory(panoId: string, signal?: AbortSignal): Promise<HistoricalCapture[]> {
    const all = await this.list(signal);
    const m = this.metas?.get(panoId);
    if (!m) throw new NoImageryError(`Pano ${panoId} is not in data/panos/`);
    const cand = (x: StoredMeta) => ({ ...toCandidate(x), creator: x.creator });
    return capturesByYear(cand(m), all.map(cand));
  }

  async getEquirectBlob(panoId: string, opts: EquirectOptions = {}): Promise<Blob> {
    const res = await this.fetchImpl(
      `${LOCAL_PANO_ROUTE}/${encodeURIComponent(panoId)}/equirect.jpg`,
      {
        signal: opts.signal,
      },
    );
    if (!res.ok) throw new NoImageryError(`data/panos/${panoId}/equirect.jpg not found`);
    return res.blob();
  }

  async getEquirect(panoId: string, opts: EquirectOptions = {}): Promise<ImageBitmap> {
    return decodeEquirect(await this.getEquirectBlob(panoId, opts), opts.maxWidth);
  }
}

function toCandidate(m: PanoMetadata): LinkCandidate {
  return {
    panoId: m.panoId,
    lat: m.lat,
    lng: m.lng,
    capturedAt: Date.parse(m.capturedAt),
    sequenceId: m.sequenceId,
  };
}
