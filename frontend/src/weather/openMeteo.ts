/**
 * Open-Meteo client: hourly weather around a capture instant (free, no key; CC BY 4.0, so the
 * UI credits it). The archive (ERA5 reanalysis) covers 1940 to a few days ago; the forecast
 * API fills in when the archive has no value yet.
 */
import { NetworkError } from '../core/errors';
import { fetchWithRetry } from '../core/http';

const ARCHIVE_URL = 'https://archive-api.open-meteo.com/v1/archive';
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const HOURLY = [
  'temperature_2m',
  'precipitation',
  'rain',
  'snowfall',
  'cloud_cover',
  'weather_code',
  'wind_speed_10m',
  'wind_direction_10m',
] as const;
const DAY_MS = 86_400_000;
const STORAGE_PREFIX = 'chronos.wx.';
const STORAGE_MAX = 60;

export interface WeatherHour {
  time: Date;
  temperature: number | null; // °C
  precipitation: number | null; // mm in the hour
  rain: number | null; // mm
  snowfall: number | null; // cm
  cloudCover: number | null; // %
  weatherCode: number | null; // WMO
  windSpeed: number | null; // km/h
  windDirection: number | null; // degrees, where the wind comes from
}

export interface WeatherSeries {
  /** IANA zone of the location, e.g. "Europe/Helsinki" (null if unknown). */
  timeZone: string | null;
  source: 'archive' | 'forecast';
  hours: WeatherHour[];
}

type Raw = {
  timezone?: string;
  hourly?: Record<string, (number | null)[]>;
};

function utcDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function parse(raw: Raw, source: WeatherSeries['source']): WeatherSeries {
  const h = raw.hourly ?? {};
  const times = h.time ?? [];
  const col = (k: string, i: number): number | null => h[k]?.[i] ?? null;
  return {
    timeZone: raw.timezone && raw.timezone !== 'GMT' ? raw.timezone : null,
    source,
    hours: times.map((t, i) => ({
      time: new Date((t ?? 0) * 1000),
      temperature: col('temperature_2m', i),
      precipitation: col('precipitation', i),
      rain: col('rain', i),
      snowfall: col('snowfall', i),
      cloudCover: col('cloud_cover', i),
      weatherCode: col('weather_code', i),
      windSpeed: col('wind_speed_10m', i),
      windDirection: col('wind_direction_10m', i),
    })),
  };
}

/** The hour nearest `at` (within 45 minutes), or null. */
export function hourAt(series: WeatherSeries, at: Date): WeatherHour | null {
  let best: WeatherHour | null = null;
  let bestD = Infinity;
  for (const h of series.hours) {
    const d = Math.abs(h.time.getTime() - at.getTime());
    if (d < bestD) {
      best = h;
      bestD = d;
    }
  }
  return best && bestD <= 45 * 60_000 ? best : null;
}

/** The part of Storage we use (injectable for tests). */
export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & {
  keys(): string[];
};

export function browserStore(): KeyValueStore | null {
  try {
    const ls = globalThis.localStorage;
    if (!ls) return null;
    return {
      getItem: (k) => ls.getItem(k),
      setItem: (k, v) => ls.setItem(k, v),
      removeItem: (k) => ls.removeItem(k),
      keys: () => Object.keys(ls),
    };
  } catch {
    return null;
  }
}

function readStored(store: KeyValueStore | null, key: string): WeatherSeries | null {
  try {
    const s = store?.getItem(STORAGE_PREFIX + key);
    if (!s) return null;
    const v = JSON.parse(s) as WeatherSeries;
    return { ...v, hours: v.hours.map((h) => ({ ...h, time: new Date(h.time) })) };
  } catch {
    return null;
  }
}

function writeStored(store: KeyValueStore | null, key: string, series: WeatherSeries): void {
  if (!store) return;
  try {
    const keys = store.keys().filter((k) => k.startsWith(STORAGE_PREFIX));
    if (keys.length >= STORAGE_MAX) for (const k of keys.slice(0, 10)) store.removeItem(k);
    store.setItem(STORAGE_PREFIX + key, JSON.stringify(series));
  } catch {
    // storage full or unavailable: memory cache only
  }
}

export class OpenMeteoClient {
  private readonly memory = new Map<string, Promise<WeatherSeries>>();

  constructor(
    private readonly fetchImpl: typeof fetch = (...a) => fetch(...a),
    private readonly store: KeyValueStore | null = browserStore(),
  ) {}

  /**
   * Hourly weather for the three days around `at` at a location (enough to cover any
   * time-zone correction). Cached in memory and localStorage per ~1 km cell and day.
   */
  series(lat: number, lng: number, at: Date, signal?: AbortSignal): Promise<WeatherSeries> {
    const key = `${lat.toFixed(2)},${lng.toFixed(2)},${utcDate(at.getTime())}`;
    let p = this.memory.get(key);
    if (!p) {
      const stored = readStored(this.store, key);
      p = stored ? Promise.resolve(stored) : this.load(lat, lng, at, key, signal);
      this.memory.set(key, p);
      p.catch(() => this.memory.delete(key));
    }
    return p;
  }

  private async load(
    lat: number,
    lng: number,
    at: Date,
    key: string,
    signal?: AbortSignal,
  ): Promise<WeatherSeries> {
    const params = new URLSearchParams({
      latitude: lat.toFixed(4),
      longitude: lng.toFixed(4),
      start_date: utcDate(at.getTime() - DAY_MS),
      end_date: utcDate(at.getTime() + DAY_MS),
      hourly: HOURLY.join(','),
      timezone: 'auto',
      timeformat: 'unixtime',
    });
    let series = await this.request(ARCHIVE_URL, params, 'archive', signal);
    if (hourAt(series, at)?.weatherCode == null) {
      // Too recent for the archive: the forecast API keeps the last few months.
      try {
        const recent = await this.request(FORECAST_URL, params, 'forecast', signal);
        if (hourAt(recent, at)?.weatherCode != null) series = recent;
      } catch {
        // keep the archive answer
      }
    }
    if (hourAt(series, at)?.weatherCode != null) writeStored(this.store, key, series);
    return series;
  }

  private async request(
    url: string,
    params: URLSearchParams,
    source: WeatherSeries['source'],
    signal?: AbortSignal,
  ): Promise<WeatherSeries> {
    const res = await fetchWithRetry(
      `${url}?${params}`,
      {},
      { retries: 2, signal, fetchImpl: this.fetchImpl },
    );
    if (!res.ok) throw new NetworkError(`Open-Meteo answered ${res.status}`);
    return parse((await res.json()) as Raw, source);
  }
}
