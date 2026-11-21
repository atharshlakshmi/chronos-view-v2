import { describe, expect, it } from 'vitest';
import { loadConfig } from './config';

describe('loadConfig', () => {
  it('treats the placeholder token as missing', () => {
    expect(loadConfig({ VITE_MAPILLARY_TOKEN: 'MLY|replace_me' }).mapillaryToken).toBeNull();
    expect(loadConfig({}).mapillaryToken).toBeNull();
  });
  it('reads values and falls back on bad numbers', () => {
    const c = loadConfig({
      VITE_MAPILLARY_TOKEN: 'MLY|abc',
      VITE_START_LAT: '52.37',
      VITE_START_LNG: 'x',
    });
    expect(c.mapillaryToken).toBe('MLY|abc');
    expect(c.start).toEqual({ lat: 52.37, lng: 24.95529 });
    expect(c.backendUrl).toBe('http://localhost:8000');
  });
});
