import { describe, expect, it, vi } from 'vitest';
import type { PanoMetadata } from '../core/types';
import type { HistoricalView, WeatherPanel } from '../ui/weatherPanel';
import { panoRotation, type Vec3 } from '../viewer/viewMath';
import type { KeyValueStore, OpenMeteoClient, WeatherSeries } from './openMeteo';
import { WeatherController } from './WeatherController';

function memoryStore(): KeyValueStore {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    keys: () => [...m.keys()],
  };
}

const META: PanoMetadata = {
  panoId: 'p1',
  source: 'mapillary',
  lat: 60.1675,
  lng: 24.9525,
  heading: 0,
  capturedAt: '2019-06-30T16:38:00Z',
  sequenceId: 'seq1',
  links: [],
  attribution: '© x / Mapillary, CC-BY-SA 4.0',
  license: 'CC-BY-SA 4.0',
};

const SERIES: WeatherSeries = {
  timeZone: 'Europe/Helsinki',
  source: 'archive',
  hours: Array.from({ length: 72 }, (_, i) => ({
    time: new Date(Date.UTC(2019, 5, 29) + i * 3_600_000),
    temperature: 19,
    precipitation: 0,
    rain: 0,
    snowfall: 0,
    cloudCover: 20,
    weatherCode: i % 24 === 17 ? 63 : 1, // raining at 17:00 UTC only (nearest to 16:38)
    windSpeed: 10,
    windDirection: 225,
  })),
};

function setup(store = memoryStore()) {
  const views: { hist?: HistoricalView } = {};
  const panel = {
    setOpen: vi.fn(),
    show: (v: HistoricalView) => (views.hist = v),
  } as unknown as WeatherPanel;
  let marker: Vec3 | null = null;
  const ctl = new WeatherController({
    viewer: { setSunMarker: (d) => (marker = d) },
    panel,
    client: { series: async () => SERIES } as unknown as OpenMeteoClient,
    image: async () => null,
    rotation: () => panoRotation(0),
    busy: () => false,
    store,
  });
  return { ctl, views, marker: () => marker, store };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('WeatherController', () => {
  it('shows the weather, local time and sun at the capture hour', async () => {
    const { ctl, views, marker } = setup();
    ctl.show(META);
    await settle();
    expect(views.hist!.summary).toMatch(/^Rain, 19\.0 °C/);
    expect(views.hist!.rows[0]).toEqual(['Local time', '2019-06-30 19:38 (UTC+3)']);
    expect(views.hist!.timeOptions.map((o) => o.hours)).toEqual([0, -3]);
    // 19:38 local in a Helsinki June: the sun is low in the west-northwest.
    expect(marker()![0]).toBeLessThan(0);
    ctl.setSunMarker(false);
    expect(marker()).toBeNull();
  });

  it('re-reads the weather for a corrected time, remembered per sequence', async () => {
    const { ctl, views, store } = setup();
    ctl.show(META);
    await settle();
    ctl.setTimeChoice(-3);
    expect(views.hist!.rows[0]![1]).toBe('2019-06-30 16:38 (UTC+3)');
    expect(views.hist!.summary).toMatch(/^Mainly clear/);
    expect(ctl.correctionFor(META)).toEqual({ hours: -3, method: 'manual' });
    // Another pano of the same sequence, after a reload.
    const again = setup(store);
    again.ctl.show({ ...META, panoId: 'p2' });
    await settle();
    expect(again.views.hist!.timeSelected).toBe(-3);
  });

  it('uses a correction saved in meta.json', async () => {
    const { ctl, views } = setup();
    ctl.show({ ...META, sequenceId: 'other', timeCorrection: { hours: -3, method: 'sun' } });
    await settle();
    expect(views.hist!.timeSelected).toBe(-3);
    expect(views.hist!.timeNote).toMatch(/saved with this pano/);
  });
});
