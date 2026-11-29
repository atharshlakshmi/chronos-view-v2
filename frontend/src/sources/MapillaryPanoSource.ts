import { MissingTokenError, NetworkError } from '../core/errors';
import { bboxAround, fromEnu, haversineM, toEnu, type LatLng } from '../core/geo';
import { fetchWithRetry, isAbortError, redact } from '../core/http';
import { Lru } from '../core/lru';
import type { HistoricalCapture, PanoLink, PanoMetadata, PanoRef } from '../core/types';
import { decodeEquirect } from './decode';
import { capturesByYear, HISTORY_RADIUS_M } from './history';
import { buildLinks, type LinkCandidate } from './links';
import {
  GRAPH_URL,
  IMAGE_FIELDS,
  isUsablePano,
  positionOf,
  toMetadata,
  type MlyImage,
} from './mapillaryApi';
import type { EquirectOptions, PanoSource, SourceAvailability } from './PanoSource';

/** Links reach this far (matches buildLinks' seqMaxDistM). */
const LINK_RADIUS_M = 30;
/**
 * Half-size of the cached area queries used for links. Graph API latency grows with the
 * number of panos returned (≈1 s at 17 m, 2.5 s at 65 m, 7 s at 120 m in dense areas), so
 * we fetch one mid-sized square and reuse it for every step that stays inside it.
 */
const AREA_HALF_M = 60;
/** First, cheap search radius for findNearest; widened only if it finds nothing. */
const NEAREST_FIRST_M = 12;
/** Links of a pano are usable from an area while it lies this far inside the area's edge. */
const AREA_MARGIN_M = AREA_HALF_M - LINK_RADIUS_M;
/**
 * Once a walk gets this far from its area's centre, the next area is fetched in the
 * background, centred PREFETCH_AHEAD_M ahead. An area query takes 1–7 s and a held walk
 * covers 6.5 m/s, so this leaves ~24 m (≈ 4 s) of lead before the old area runs out.
 */
const PREFETCH_AT_M = 6;
const PREFETCH_AHEAD_M = 24;

interface Area {
  center: LatLng;
  images: Promise<MlyImage[]>;
  ready: boolean;
}
const MAX_AREAS = 6;

export class MapillaryPanoSource implements PanoSource {
  readonly name = 'mapillary' as const;
  readonly label = 'Mapillary';
  readonly hasPreview = true;

  private images = new Lru<string, MlyImage>(2000);
  private links = new Lru<string, PanoLink[]>(500);
  private blobs = new Lru<string, Blob>(8);
  private inflight = new Map<string, Promise<Blob>>();
  /** Most recent first. */
  private areas: Area[] = [];

  constructor(
    private readonly token: string | null,
    private readonly fetchImpl: typeof fetch = (...a) => fetch(...a),
  ) {}

  async availability(): Promise<SourceAvailability> {
    return this.token
      ? { ok: true }
      : { ok: false, reason: 'No Mapillary token: set VITE_MAPILLARY_TOKEN in .env (see README).' };
  }

  private async graph<T>(
    path: string,
    params: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (!this.token) throw new MissingTokenError('No Mapillary token configured.');
    const qs = new URLSearchParams({ ...params, access_token: this.token });
    const url = `${GRAPH_URL}/${path}?${qs}`;
    const res = await fetchWithRetry(url, {}, { signal, fetchImpl: this.fetchImpl });
    const body = (await res.json().catch(() => null)) as
      (T & { error?: { code?: number; message?: string } }) | null;
    // Code 190 = invalid OAuth token (Mapillary returns it with 400 or 401).
    if (body?.error?.code === 190 || res.status === 401) {
      throw new MissingTokenError(
        'Mapillary rejected the token. Check VITE_MAPILLARY_TOKEN in .env.',
      );
    }
    if (!res.ok || !body) {
      throw new NetworkError(`Mapillary ${res.status}: ${body?.error?.message ?? redact(url)}`);
    }
    return body;
  }

  /** All usable panos in a square around center; also fills the image cache. */
  private async panosAround(
    lat: number,
    lng: number,
    radiusM: number,
    signal?: AbortSignal,
  ): Promise<MlyImage[]> {
    const bbox = bboxAround({ lat, lng }, radiusM)
      .map((v) => v.toFixed(6))
      .join(',');
    const body = await this.graph<{ data: MlyImage[] }>(
      'images',
      { bbox, is_pano: 'true', fields: IMAGE_FIELDS, limit: '2000' },
      signal,
    );
    const usable = body.data.filter(isUsablePano);
    for (const img of usable) this.images.set(img.id, img);
    return usable;
  }

  async findNearest(
    lat: number,
    lng: number,
    radiusM = 50,
    signal?: AbortSignal,
  ): Promise<PanoRef | null> {
    const radii = radiusM > NEAREST_FIRST_M ? [NEAREST_FIRST_M, radiusM] : [radiusM];
    for (const r of radii) {
      const panos = await this.panosAround(lat, lng, r, signal);
      let best: { img: MlyImage; d: number } | null = null;
      for (const img of panos) {
        const p = positionOf(img)!;
        const d = haversineM({ lat, lng }, p);
        if (d <= r && (!best || d < best.d)) best = { img, d };
      }
      if (best) {
        const p = positionOf(best.img)!;
        return { panoId: best.img.id, source: 'mapillary', lat: p.lat, lng: p.lng };
      }
    }
    return null;
  }

  private async image(panoId: string, signal?: AbortSignal): Promise<MlyImage> {
    const cached = this.images.get(panoId);
    if (cached) return cached;
    const img = await this.graph<MlyImage>(
      encodeURIComponent(panoId),
      { fields: IMAGE_FIELDS },
      signal,
    );
    this.images.set(img.id, img);
    return img;
  }

  /** Fast: usually served from cache (search results include full metadata). */
  async getMetadata(panoId: string, signal?: AbortSignal): Promise<PanoMetadata> {
    const img = await this.image(panoId, signal);
    return toMetadata(img, this.links.get(panoId) ?? []);
  }

  async getLinks(panoId: string, signal?: AbortSignal): Promise<PanoLink[]> {
    const cached = this.links.get(panoId);
    if (cached) return cached;
    const img = await this.image(panoId, signal);
    const around = await this.areaAround(positionOf(img)!, signal);
    const links = buildLinks(toCandidate(img), around.map(toCandidate));
    this.links.set(panoId, links);
    this.prefetchAhead(positionOf(img)!);
    return links;
  }

  /**
   * Walking towards the edge of the loaded area: start loading the next one, centred
   * PREFETCH_AT_M beyond the walker in the direction away from the current centre, so
   * later steps find their links already cached instead of pausing for a query.
   */
  private prefetchAhead(p: LatLng): void {
    const home = this.areas.find((a) => a.ready && covers(a.center, p, AREA_MARGIN_M));
    if (!home) return;
    const e = toEnu(home.center, p);
    const dist = Math.hypot(e.x, e.y);
    if (dist < PREFETCH_AT_M) return;
    const ahead = fromEnu(p, {
      x: (e.x / dist) * PREFETCH_AHEAD_M,
      y: (e.y / dist) * PREFETCH_AHEAD_M,
    });
    // Already loaded or loading an area that keeps us covered for the next stretch?
    if (this.areas.some((a) => a !== home && covers(a.center, ahead, AREA_MARGIN_M))) return;
    this.newArea(ahead);
  }

  async getHistory(panoId: string, signal?: AbortSignal): Promise<HistoricalCapture[]> {
    const img = await this.image(panoId, signal);
    // The link area (≥ 30 m around p) also covers the history radius, so this is usually free.
    const around = await this.areaAround(positionOf(img)!, signal);
    const withCreator = (i: MlyImage) => ({ ...toCandidate(i), creator: i.creator?.username });
    return capturesByYear(withCreator(img), around.map(withCreator), HISTORY_RADIUS_M);
  }

  /**
   * Panos in a cached area that covers p's link radius (preferring one already loaded over a
   * prefetch still in flight), or in a new area centred on p.
   */
  private async areaAround(p: LatLng, signal?: AbortSignal): Promise<MlyImage[]> {
    const hits = this.areas.filter((a) => covers(a.center, p, AREA_MARGIN_M));
    const area = hits.find((a) => a.ready) ?? hits[0] ?? this.newArea(p);
    this.areas = [area, ...this.areas.filter((a) => a !== area)];
    const images = await area.images;
    signal?.throwIfAborted();
    return images;
  }

  /** Start an area query. Not tied to any caller's signal: areas are shared by later steps. */
  private newArea(center: LatLng): Area {
    const area: Area = {
      center,
      images: this.panosAround(center.lat, center.lng, AREA_HALF_M),
      ready: false,
    };
    area.images.then(
      () => (area.ready = true),
      () => (this.areas = this.areas.filter((a) => a !== area)),
    );
    this.areas = [area, ...this.areas].slice(0, MAX_AREAS);
    return area;
  }

  async getEquirectBlob(panoId: string, opts: EquirectOptions = {}): Promise<Blob> {
    const size = opts.size ?? 'full';
    const key = `${panoId}:${size}`;
    const cached = this.blobs.get(key);
    if (cached) return cached;
    // Share one download between concurrent callers (e.g. prefetch + click).
    let p = this.inflight.get(key);
    if (!p) {
      p = this.download(panoId, size, opts.signal).finally(() => this.inflight.delete(key));
      this.inflight.set(key, p);
    }
    try {
      const blob = await p;
      this.blobs.set(key, blob);
      return blob;
    } catch (err) {
      // The shared download was aborted by *another* caller: start our own.
      if (isAbortError(err) && !opts.signal?.aborted) return this.getEquirectBlob(panoId, opts);
      throw err;
    }
  }

  private async download(
    panoId: string,
    size: 'preview' | 'full',
    signal?: AbortSignal,
  ): Promise<Blob> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const img = await this.image(panoId, signal);
      const url =
        size === 'full' ? (img.thumb_original_url ?? img.thumb_2048_url) : img.thumb_2048_url;
      if (!url) throw new NetworkError(`Mapillary image ${panoId} has no thumbnail URL`);
      const res = await fetchWithRetry(url, {}, { signal, fetchImpl: this.fetchImpl });
      if (res.ok) return res.blob();
      // Thumbnail URLs are signed and expire: refresh the metadata once and retry.
      if ((res.status === 403 || res.status === 410) && attempt === 0) {
        this.images.delete(panoId);
        continue;
      }
      throw new NetworkError(`Image download failed (${res.status}) for ${panoId}`);
    }
    throw new NetworkError(`Image download failed for ${panoId}`);
  }

  async getEquirect(panoId: string, opts: EquirectOptions = {}): Promise<ImageBitmap> {
    return decodeEquirect(await this.getEquirectBlob(panoId, opts), opts.maxWidth);
  }
}

function covers(center: LatLng, p: LatLng, margin: number): boolean {
  const e = toEnu(center, p);
  return Math.abs(e.x) <= margin && Math.abs(e.y) <= margin;
}

function toCandidate(img: MlyImage): LinkCandidate {
  const p = positionOf(img)!;
  return {
    panoId: img.id,
    lat: p.lat,
    lng: p.lng,
    capturedAt: img.captured_at ?? 0,
    sequenceId: img.sequence,
  };
}
