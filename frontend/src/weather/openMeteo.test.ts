import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hourAt, OpenMeteoClient, type KeyValueStore } from './openMeteo';

function memoryStore(): KeyValueStore {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    keys: () => [...m.keys()],
  };
}

const T0 = Date.UTC(2021, 5, 13) / 1000;

function payload(code: (i: number) => number | null, timezone = 'Europe/Helsinki') {
  const time = Array.from({ length: 72 }, (_, i) => T0 + i * 3600);
  return {
    timezone,
    hourly: {
      time,
      temperature_2m: time.map((_, i) => 10 + i / 10),
      weather_code: time.map((_, i) => code(i)),
      cloud_cover: time.map(() => 50),
    },
  };
}

function fakeFetch(...bodies: unknown[]) {
  return vi.fn(async () => new Response(JSON.stringify(bodies.shift()), { status: 200 }));
}

describe('OpenMeteoClient', () => {
  let store = memoryStore();
  beforeEach(() => (store = memoryStore()));
  const at = new Date('2021-06-14T12:20:00Z');

  it('reads the hour nearest the capture and caches the day', async () => {
    const fetch = fakeFetch(payload(() => 3));
    const client = new OpenMeteoClient(fetch, store);
    const s = await client.series(60.1675, 24.9525, at);
    expect(s.timeZone).toBe('Europe/Helsinki');
    expect(s.source).toBe('archive');
    const h = hourAt(s, at)!;
    expect(h.time.toISOString()).toBe('2021-06-14T12:00:00.000Z');
    expect(h.weatherCode).toBe(3);
    await client.series(60.1675, 24.9525, new Date('2021-06-14T15:00:00Z'));
    expect(fetch).toHaveBeenCalledTimes(1);
    const url = String((fetch.mock.calls[0] as unknown[])[0]);
    expect(url).toContain('archive-api.open-meteo.com');
    expect(url).toContain('start_date=2021-06-13');
    expect(url).toContain('timeformat=unixtime');
  });

  it('falls back to the forecast API when the archive has no value yet', async () => {
    const fetch = fakeFetch(
      payload(() => null),
      payload(() => 61),
    );
    const s = await new OpenMeteoClient(fetch, store).series(60.1675, 24.9525, at);
    expect(s.source).toBe('forecast');
    expect(hourAt(s, at)!.weatherCode).toBe(61);
  });

  it('reuses a stored day across reloads', async () => {
    await new OpenMeteoClient(fakeFetch(payload(() => 2)), store).series(60.1675, 24.9525, at);
    const fetch = fakeFetch();
    const s = await new OpenMeteoClient(fetch, store).series(60.1675, 24.9525, at);
    expect(fetch).not.toHaveBeenCalled();
    expect(hourAt(s, at)!.weatherCode).toBe(2);
  });

  it('has no hour far from the data', () => {
    expect(hourAt({ timeZone: null, source: 'archive', hours: [] }, at)).toBeNull();
  });
});
