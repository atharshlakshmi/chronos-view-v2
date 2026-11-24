import { describe, expect, it } from 'vitest';
import { creativeEffects, historicalEffects, isNeutral, NEUTRAL } from './effects';

describe('effects', () => {
  it('neutral parameters skip the pass', () => {
    expect(isNeutral(NEUTRAL)).toBe(true);
    expect(isNeutral({ ...NEUTRAL, sunDir: [0, 1, 0] })).toBe(true);
    expect(isNeutral({ ...NEUTRAL, sunDir: [0, 1, 0], sunMarker: true })).toBe(false);
  });

  it('historical mode never grades the photo', () => {
    const e = historicalEffects({
      weatherCode: 63,
      cloudCover: 100,
      sunAltitude: -20,
      sunDir: [0, -1, 0],
      weatherEffects: true,
      sunMarker: false,
    });
    expect(e.rain).toBeGreaterThan(0);
    expect(e.exposure).toBe(1);
    expect(e.sky.amount).toBe(0);
    expect(e.stars).toBe(0);
  });

  it('historical effects can be switched off, leaving only the marker', () => {
    const e = historicalEffects({
      weatherCode: 45,
      cloudCover: 100,
      sunAltitude: 20,
      sunDir: [0, 1, 0],
      weatherEffects: false,
      sunMarker: true,
    });
    expect({ ...e, sunDir: null, sunMarker: false }).toEqual(NEUTRAL);
  });

  it('creative auto look follows the sun', () => {
    const at = (sunAltitude: number) =>
      creativeEffects({
        weather: 'clear',
        look: 'auto',
        sunAltitude,
        sunDir: null,
        sunMarker: false,
      });
    expect(isNeutral(at(40))).toBe(true);
    expect(at(3).sunGlow).toBeGreaterThan(0);
    expect(at(-20).exposure).toBeLessThan(0.3);
    expect(at(-20).stars).toBe(1);
  });

  it('creative weather presets visibly change the scene', () => {
    const base = { look: 'day', sunAltitude: 40, sunDir: null, sunMarker: false } as const;
    expect(creativeEffects({ ...base, weather: 'rain' }).rain).toBeGreaterThan(0.5);
    expect(creativeEffects({ ...base, weather: 'fog' }).fog).toBeGreaterThan(0.5);
    expect(creativeEffects({ ...base, weather: 'snow' }).snow).toBeGreaterThan(0.5);
    // Overcast night hides the stars.
    expect(creativeEffects({ ...base, look: 'night', weather: 'rain' }).stars).toBeLessThan(0.2);
  });
});
