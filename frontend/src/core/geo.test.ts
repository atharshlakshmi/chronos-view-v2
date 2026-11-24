import { describe, expect, it } from 'vitest';
import {
  angleDiffDeg,
  bearingDeg,
  fromEnu,
  haversineM,
  suncalcAzimuthToBearing,
  toEnu,
  uToYaw,
  wrapDeg,
  yawToU,
} from './geo';

const origin = { lat: 37.8703, lng: -122.2595 };

describe('wrapDeg / angleDiffDeg', () => {
  it('normalises into [0, 360)', () => {
    expect(wrapDeg(0)).toBe(0);
    expect(wrapDeg(360)).toBe(0);
    expect(wrapDeg(-90)).toBe(270);
    expect(wrapDeg(725)).toBe(5);
    expect(Object.is(wrapDeg(-360), 0)).toBe(true);
  });
  it('gives the shortest signed difference', () => {
    expect(angleDiffDeg(350, 10)).toBe(20);
    expect(angleDiffDeg(10, 350)).toBe(-20);
    expect(angleDiffDeg(0, 180)).toBe(180);
  });
});

describe('haversineM / bearingDeg', () => {
  it('one degree of latitude ≈ 111.2 km', () => {
    expect(haversineM({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111_195, -1);
  });
  it('zero distance to itself', () => {
    expect(haversineM(origin, origin)).toBe(0);
  });
  it('cardinal bearings', () => {
    expect(bearingDeg(origin, { lat: origin.lat + 0.001, lng: origin.lng })).toBeCloseTo(0, 6);
    expect(bearingDeg(origin, { lat: origin.lat, lng: origin.lng + 0.001 })).toBeCloseTo(90, 2);
    expect(bearingDeg(origin, { lat: origin.lat - 0.001, lng: origin.lng })).toBeCloseTo(180, 6);
    expect(bearingDeg(origin, { lat: origin.lat, lng: origin.lng - 0.001 })).toBeCloseTo(270, 2);
  });
});

describe('ENU', () => {
  it('north and east offsets have the right sign and size', () => {
    const p = { lat: origin.lat + 0.001, lng: origin.lng + 0.001 };
    const e = toEnu(origin, p);
    expect(e.y).toBeCloseTo(111.2, 0);
    expect(e.x).toBeCloseTo(111.2 * Math.cos((origin.lat * Math.PI) / 180), 0);
  });
  it('agrees with haversine at street scale', () => {
    const p = { lat: origin.lat + 0.0007, lng: origin.lng - 0.0011 };
    const e = toEnu(origin, p);
    expect(Math.hypot(e.x, e.y)).toBeCloseTo(haversineM(origin, p), 1);
  });
  it('round-trips', () => {
    const p = fromEnu(origin, { x: 123.4, y: -56.7 });
    const e = toEnu(origin, p);
    expect(e.x).toBeCloseTo(123.4, 6);
    expect(e.y).toBeCloseTo(-56.7, 6);
  });
});

describe('equirect u ↔ yaw', () => {
  it('centre column looks along heading', () => {
    expect(uToYaw(0.5, 0)).toBe(0);
    expect(uToYaw(0.5, 123)).toBe(123);
  });
  it('quarter columns are ±90°', () => {
    expect(uToYaw(0.75, 0)).toBe(90);
    expect(uToYaw(0.25, 0)).toBe(270);
    expect(uToYaw(0, 0)).toBe(180);
  });
  it('round-trips across the seam', () => {
    for (const heading of [0, 45, 200, 359]) {
      for (const u of [0, 0.1, 0.5, 0.9, 0.999]) {
        expect(yawToU(uToYaw(u, heading), heading)).toBeCloseTo(u, 9);
      }
    }
  });
});

describe('suncalc azimuth → bearing', () => {
  it('south (0) → 180, west (+π/2) → 270, east (−π/2) → 90', () => {
    expect(suncalcAzimuthToBearing(0)).toBeCloseTo(180);
    expect(suncalcAzimuthToBearing(Math.PI / 2)).toBeCloseTo(270);
    expect(suncalcAzimuthToBearing(-Math.PI / 2)).toBeCloseTo(90);
    expect(suncalcAzimuthToBearing(Math.PI)).toBeCloseTo(0);
  });
});

describe('bboxAround', () => {
  it('spans 2·radius in both directions', async () => {
    const { bboxAround } = await import('./geo');
    const [w, s, e, n] = bboxAround(origin, 50);
    expect(haversineM({ lat: s, lng: origin.lng }, { lat: n, lng: origin.lng })).toBeCloseTo(
      100,
      0,
    );
    expect(haversineM({ lat: origin.lat, lng: w }, { lat: origin.lat, lng: e })).toBeCloseTo(
      100,
      0,
    );
  });
});

describe('compassPoint', () => {
  it('names the nearest of eight points', async () => {
    const { compassPoint } = await import('./geo');
    expect(compassPoint(0)).toBe('N');
    expect(compassPoint(215)).toBe('SW');
    expect(compassPoint(350)).toBe('N');
    expect(compassPoint(-90)).toBe('W');
  });
});
