import SunCalc from 'suncalc';
import { suncalcAzimuthToBearing } from '../core/geo';
import { directionFor, type Vec3 } from '../viewer/viewMath';

const DEG = 180 / Math.PI;

export interface SunPosition {
  /** Compass bearing, degrees (0 = north, clockwise). */
  bearing: number;
  /** Degrees above the horizon (negative below). */
  altitude: number;
}

export function sunPosition(at: Date, lat: number, lng: number): SunPosition {
  const p = SunCalc.getPosition(at, lat, lng);
  return { bearing: suncalcAzimuthToBearing(p.azimuth), altitude: p.altitude * DEG };
}

/** Unit direction towards the sun in the viewer frame (x east, y up, z south). */
export function sunDirection(p: SunPosition): Vec3 {
  return directionFor(p.bearing, p.altitude);
}

/**
 * Light by sun altitude: golden hour below 6° (suncalc's definition), twilight from sunset
 * (−0.833°) to civil dusk (−6°), night below.
 */
export type SunPhase = 'day' | 'golden' | 'twilight' | 'night';

export function sunPhase(altitude: number): SunPhase {
  if (altitude >= 6) return 'day';
  if (altitude >= -0.833) return 'golden';
  if (altitude >= -6) return 'twilight';
  return 'night';
}

export interface SunDay {
  sunrise: Date | null;
  sunset: Date | null;
  /** Evening golden hour starts (sun at 6°). */
  goldenHour: Date | null;
  /** Civil dusk (sun at −6°). */
  dusk: Date | null;
  solarNoon: Date | null;
  /** Sun at its lowest. */
  nadir: Date | null;
}

const valid = (d: Date | undefined): Date | null => (d && !Number.isNaN(d.getTime()) ? d : null);

/**
 * Sun times for the day containing `at` (suncalc works from the date's UTC noon). At high
 * latitudes some events don't happen (e.g. no dusk in a Helsinki June): those are null.
 */
export function sunDay(at: Date, lat: number, lng: number): SunDay {
  const t = SunCalc.getTimes(at, lat, lng);
  return {
    sunrise: valid(t.sunrise),
    sunset: valid(t.sunset),
    goldenHour: valid(t.goldenHour),
    dusk: valid(t.dusk),
    solarNoon: valid(t.solarNoon),
    nadir: valid(t.nadir),
  };
}

/** Angle between two unit vectors, degrees. */
export function angleBetweenDeg(a: Vec3, b: Vec3): number {
  const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return Math.acos(Math.max(-1, Math.min(1, d))) * DEG;
}
