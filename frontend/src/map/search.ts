import { NetworkError } from '../core/errors';
import { isAbortError } from '../core/http';
import type { LatLng } from '../core/geo';

/**
 * Place search with OpenStreetMap Nominatim (free, no key). Its usage policy allows at most
 * one request per second and forbids search-as-you-type, so we only search when the user
 * submits, space requests out, and cache answers. Results are © OpenStreetMap contributors.
 */
const ENDPOINT = 'https://nominatim.openstreetmap.org/search';
const MIN_INTERVAL_MS = 1100;

export interface Place extends LatLng {
  name: string;
  /** Short type, e.g. "square", "city". */
  kind: string;
}

interface NominatimResult {
  lat: string;
  lon: string;
  display_name: string;
  type?: string;
  addresstype?: string;
}

export class PlaceSearch {
  private readonly cache = new Map<string, Place[]>();
  private last = 0;

  constructor(private readonly fetchImpl: typeof fetch = (...a) => fetch(...a)) {}

  async search(query: string, signal?: AbortSignal): Promise<Place[]> {
    const q = query.trim().replace(/\s+/g, ' ');
    if (q.length < 2) return [];
    const key = q.toLowerCase();
    const hit = this.cache.get(key);
    if (hit) return hit;
    const wait = this.last + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.last = Date.now();
    const url = `${ENDPOINT}?${new URLSearchParams({ q, format: 'jsonv2', limit: '6' })}`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, { signal, headers: { Accept: 'application/json' } });
    } catch (err) {
      if (isAbortError(err)) throw err;
      throw new NetworkError('Place search is unreachable (OpenStreetMap Nominatim).', {
        cause: err,
      });
    }
    if (!res.ok) throw new NetworkError(`Place search failed (HTTP ${res.status}).`);
    const places = ((await res.json()) as NominatimResult[]).map((r) => ({
      lat: Number(r.lat),
      lng: Number(r.lon),
      name: r.display_name,
      kind: r.addresstype ?? r.type ?? '',
    }));
    this.cache.set(key, places);
    return places;
  }
}
