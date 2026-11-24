import { describe, expect, it } from 'vitest';
import { sunDay, sunDirection, sunPhase, sunPosition } from './sun';

const HELSINKI = { lat: 60.1675, lng: 24.9525 };

describe('sun', () => {
  it('is due south and high at solar noon in a Helsinki June', () => {
    const day = sunDay(new Date('2021-06-14T12:00:00Z'), HELSINKI.lat, HELSINKI.lng);
    const p = sunPosition(day.solarNoon!, HELSINKI.lat, HELSINKI.lng);
    expect(p.bearing).toBeCloseTo(180, 0);
    expect(p.altitude).toBeGreaterThan(52);
    expect(p.altitude).toBeLessThan(54);
    // Solar noon there is about 10:20 UTC.
    expect(day.solarNoon!.getUTCHours()).toBe(10);
  });

  it('never gets properly dark around midsummer in Helsinki', () => {
    const day = sunDay(new Date('2021-06-21T12:00:00Z'), HELSINKI.lat, HELSINKI.lng);
    expect(day.sunset).not.toBeNull();
    const lowest = sunPosition(day.nadir!, HELSINKI.lat, HELSINKI.lng);
    expect(sunPhase(lowest.altitude)).toBe('night'); // just: about −6.6°
    expect(lowest.altitude).toBeGreaterThan(-8);
  });

  it('points the viewer frame at the sun (x east, y up, z south)', () => {
    const east = sunDirection({ bearing: 90, altitude: 0 });
    expect(east[0]).toBeCloseTo(1);
    const south = sunDirection({ bearing: 180, altitude: 0 });
    expect(south[2]).toBeCloseTo(1);
    const up = sunDirection({ bearing: 0, altitude: 90 });
    expect(up[1]).toBeCloseTo(1);
  });

  it('names the light by altitude', () => {
    expect(sunPhase(30)).toBe('day');
    expect(sunPhase(3)).toBe('golden');
    expect(sunPhase(-3)).toBe('twilight');
    expect(sunPhase(-10)).toBe('night');
  });
});
