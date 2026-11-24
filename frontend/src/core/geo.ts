/**
 * The single home for coordinate maths (mirrored in backend/pipeline/geo.py).
 *
 * Conventions:
 * - Local ENU metres (x = east, y = north, z = up) around an origin.
 * - Yaw/bearing in degrees: 0 = north, clockwise positive, normalised to [0, 360).
 * - Equirect column u ∈ [0, 1) maps to yaw = heading + (u − 0.5)·360°,
 *   i.e. the image centre column looks along `heading`.
 * - suncalc azimuth is measured from south, westward positive (radians);
 *   compass bearing = azimuth_deg + 180.
 */

export const EARTH_RADIUS_M = 6_371_008.8;

const DEG = Math.PI / 180;

export interface LatLng {
  lat: number;
  lng: number;
}

export interface Enu {
  x: number; // east, metres
  y: number; // north, metres
}

/** Normalise any angle in degrees to [0, 360). */
export function wrapDeg(deg: number): number {
  const r = deg % 360;
  return r < 0 ? r + 360 : r === 0 ? 0 : r; // also maps -0 to 0
}

/** Signed smallest difference b − a in degrees, in (−180, 180]. */
export function angleDiffDeg(a: number, b: number): number {
  const d = wrapDeg(b - a);
  return d > 180 ? d - 360 : d;
}

/** Great-circle distance in metres. */
export function haversineM(a: LatLng, b: LatLng): number {
  const dLat = (b.lat - a.lat) * DEG;
  const dLng = (b.lng - a.lng) * DEG;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial compass bearing from a to b, degrees in [0, 360). */
export function bearingDeg(a: LatLng, b: LatLng): number {
  const φ1 = a.lat * DEG;
  const φ2 = b.lat * DEG;
  const Δλ = (b.lng - a.lng) * DEG;
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return wrapDeg(Math.atan2(y, x) / DEG);
}

/**
 * Local tangent-plane ENU offset of p from origin. Equirectangular approximation:
 * error is well under 1 cm per 100 m at street scale, which is all we need.
 */
export function toEnu(origin: LatLng, p: LatLng): Enu {
  const latMid = ((origin.lat + p.lat) / 2) * DEG;
  return {
    x: (p.lng - origin.lng) * DEG * EARTH_RADIUS_M * Math.cos(latMid),
    y: (p.lat - origin.lat) * DEG * EARTH_RADIUS_M,
  };
}

/** Inverse of toEnu. */
export function fromEnu(origin: LatLng, e: Enu): LatLng {
  const lat = origin.lat + e.y / EARTH_RADIUS_M / DEG;
  const latMid = ((origin.lat + lat) / 2) * DEG;
  return { lat, lng: origin.lng + e.x / (EARTH_RADIUS_M * Math.cos(latMid)) / DEG };
}

/** Equirect column u ∈ [0, 1) → world yaw (degrees). */
export function uToYaw(u: number, headingDeg: number): number {
  return wrapDeg(headingDeg + (u - 0.5) * 360);
}

/** World yaw (degrees) → equirect column u ∈ [0, 1). */
export function yawToU(yawDeg: number, headingDeg: number): number {
  const u = wrapDeg(yawDeg - headingDeg) / 360 + 0.5;
  return u >= 1 ? u - 1 : u;
}

/** suncalc azimuth (radians, from south, westward) → compass bearing in degrees. */
export function suncalcAzimuthToBearing(azimuthRad: number): number {
  return wrapDeg(azimuthRad / DEG + 180);
}

/** [minLng, minLat, maxLng, maxLat] of a square of half-size radiusM around center. */
export function bboxAround(center: LatLng, radiusM: number): [number, number, number, number] {
  const sw = fromEnu(center, { x: -radiusM, y: -radiusM });
  const ne = fromEnu(center, { x: radiusM, y: radiusM });
  return [sw.lng, sw.lat, ne.lng, ne.lat];
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

/** Nearest of the eight compass points for a bearing in degrees. */
export function compassPoint(bearingDeg: number): string {
  return COMPASS[Math.round(wrapDeg(bearingDeg) / 45) % 8]!;
}
