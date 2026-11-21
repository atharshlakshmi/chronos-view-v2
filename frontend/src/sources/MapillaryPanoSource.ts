import { MissingTokenError, NetworkError } from '../core/errors';
import { bboxAround, haversineM, toEnu, type LatLng } from '../core/geo';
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

interface Area {
  center: LatLng;
  images: Promise<MlyImage[]>;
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
    return links;
  }

  async getHistory(panoId: string, signal?: AbortSignal): Promise<HistoricalCapture[]> {
    const img = await this.image(panoId, signal);
    // The link area (≥ 30 m around p) also covers the history radius, so this is usually free.
    const around = await this.areaAround(positionOf(img)!, signal);
    const withCreator = (i: MlyImage) => ({ ...toCandidate(i), creator: i.creator?.username });
    return capturesByYear(withCreator(img), around.map(withCreator), HISTORY_RADIUS_M);
  }

  /** Panos in a cached area that covers p's link radius, or in a new area centred on p. */
  private async areaAround(p: LatLng, signal?: AbortSignal): Promise<MlyImage[]> {
    const margin = AREA_HALF_M - LINK_RADIUS_M;
    const hit = this.areas.find((a) => {
      const e = toEnu(a.center, p);
      return Math.abs(e.x) <= margin && Math.abs(e.y) <= margin;
    });
    // Not tied to the caller's signal: an area is shared by later steps and prefetches.
    const area = hit ?? { center: p, images: this.panosAround(p.lat, p.lng, AREA_HALF_M) };
    this.areas = [area, ...this.areas.filter((a) => a !== area)].slice(0, MAX_AREAS);
    area.images.catch(() => {
      this.areas = this.areas.filter((a) => a !== area);
    });
    const images = await area.images;
    signal?.throwIfAborted();
    return images;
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
