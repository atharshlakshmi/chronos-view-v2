import { describe, expect, it } from 'vitest';
import {
  attributionFor,
  headingOf,
  isUsablePano,
  positionOf,
  toMetadata,
  type MlyImage,
} from './mapillaryApi';

const img: MlyImage = {
  id: '138677948338749',
  geometry: { type: 'Point', coordinates: [24.95562, 60.16795] },
  computed_geometry: { type: 'Point', coordinates: [24.95543, 60.16799] },
  captured_at: 1625398153000,
  compass_angle: 269.77,
  computed_compass_angle: 259.34,
  computed_rotation: [1.14, 1.33, -1.37],
  computed_altitude: 2.6,
  sequence: 'XyjhNspcVBMP1iAb6eutQk',
  camera_type: 'spherical',
  width: 5640,
  height: 2820,
  creator: { username: 'kino', id: '1' },
  thumb_2048_url: 'https://example/2048.jpg',
  thumb_original_url: 'https://example/orig.jpg',
  is_pano: true,
};

describe('Mapillary mapping', () => {
  it('prefers SfM-computed position and heading', () => {
    expect(positionOf(img)).toEqual({ lat: 60.16799, lng: 24.95543 });
    expect(headingOf(img)).toBe(259.34);
    expect(headingOf({ ...img, computed_compass_angle: undefined })).toBe(269.77);
  });

  it('accepts only 2:1 panos with imagery and position', () => {
    expect(isUsablePano(img)).toBe(true);
    expect(isUsablePano({ ...img, is_pano: false })).toBe(false);
    expect(isUsablePano({ ...img, width: 4000, height: 3000 })).toBe(false);
    expect(isUsablePano({ ...img, thumb_2048_url: undefined })).toBe(false);
    expect(isUsablePano({ ...img, geometry: undefined, computed_geometry: undefined })).toBe(false);
  });

  it('builds metadata with attribution and licence', () => {
    const m = toMetadata(img, []);
    expect(m).toMatchObject({
      panoId: '138677948338749',
      source: 'mapillary',
      heading: 259.34,
      capturedAt: '2021-07-04T11:29:13.000Z',
      creator: 'kino',
      attribution: '© kino / Mapillary, CC-BY-SA 4.0',
      license: 'CC-BY-SA 4.0',
      sequenceId: 'XyjhNspcVBMP1iAb6eutQk',
    });
    expect(m.pose?.rotation).toEqual([1.14, 1.33, -1.37]);
    expect(m.sourceUrl).toContain('pKey=138677948338749');
    expect(attributionFor(undefined)).toBe('© unknown / Mapillary, CC-BY-SA 4.0');
  });
});
