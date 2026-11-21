/**
 * Viewer world frame: x = east, y = up, z = south (so north = −z), matching three.js's
 * default camera looking down −z. Yaw is a compass bearing (0 = north, clockwise).
 * The shader in panoShader.ts implements equirectUv() in GLSL; keep the two in sync.
 */
import { wrapDeg } from '../core/geo';

const DEG = Math.PI / 180;

export type Vec3 = [number, number, number];

/** Unit view direction for a compass yaw and pitch (degrees). */
export function directionFor(yawDeg: number, pitchDeg: number): Vec3 {
  const y = yawDeg * DEG;
  const p = pitchDeg * DEG;
  return [Math.sin(y) * Math.cos(p), Math.sin(p), -Math.cos(y) * Math.cos(p)];
}

/** Compass yaw and pitch (degrees) of a direction. */
export function yawPitchOf(d: Vec3): { yaw: number; pitch: number } {
  const len = Math.hypot(d[0], d[1], d[2]) || 1;
  return {
    yaw: wrapDeg(Math.atan2(d[0], -d[2]) / DEG),
    pitch: Math.asin(Math.max(-1, Math.min(1, d[1] / len))) / DEG,
  };
}

/**
 * Texture coordinates for a world direction in an equirect whose centre column looks along
 * headingDeg. v = 0 is the top row (textures are uploaded with flipY = false).
 */
export function equirectUv(d: Vec3, headingDeg: number): [number, number] {
  const { yaw, pitch } = yawPitchOf(d);
  const u = wrapDeg(yaw - headingDeg) / 360 + 0.5;
  return [u >= 1 ? u - 1 : u, 0.5 - pitch / 180];
}

/** Horizontal FOV from vertical FOV and aspect ratio (degrees). */
export function horizontalFov(vfovDeg: number, aspect: number): number {
  return (2 * Math.atan(Math.tan((vfovDeg * DEG) / 2) * aspect)) / DEG;
}

export const FOV_MIN = 30;
export const FOV_MAX = 100;
export const PITCH_LIMIT = 85;

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Row-major 3×3 matrix. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

/** Rodrigues: axis-angle vector (radians) → rotation matrix. */
export function rodrigues(r: [number, number, number]): Mat3 {
  const th = Math.hypot(r[0], r[1], r[2]);
  if (th < 1e-12) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const [x, y, z] = [r[0] / th, r[1] / th, r[2] / th];
  const c = Math.cos(th);
  const s = Math.sin(th);
  const t = 1 - c;
  return [
    c + x * x * t,
    x * y * t - z * s,
    x * z * t + y * s,
    y * x * t + z * s,
    c + y * y * t,
    y * z * t - x * s,
    z * x * t - y * s,
    z * y * t + x * s,
    c + z * z * t,
  ];
}

function mul(a: Mat3, b: Mat3): Mat3 {
  const o: number[] = [];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      let sum = 0;
      for (let k = 0; k < 3; k++) sum += a[i * 3 + k]! * b[k * 3 + j]!;
      o.push(sum);
    }
  }
  return o as Mat3;
}

/** Viewer world (x east, y up, z south) → ENU (east, north, up). */
const VIEWER_TO_ENU: Mat3 = [1, 0, 0, 0, 0, -1, 0, 1, 0];

/**
 * Matrix taking a viewer-world direction into the pano's camera frame (OpenSfM convention,
 * as used by Mapillary: x right, y down, z forward = image centre column).
 *
 * With Mapillary's computed_rotation (world→camera axis-angle, world = ENU) the pano is
 * levelled by SfM; some captures are tilted >20° (verified in Stage 1, see HANDOFF.md).
 * Without it we assume a level camera facing headingDeg, which reproduces the geo.ts
 * convention u = (yaw − heading)/360 + 0.5.
 */
export function panoRotation(headingDeg: number, rotation?: [number, number, number]): Mat3 {
  let worldToCam: Mat3;
  if (rotation) {
    worldToCam = rodrigues(rotation);
  } else {
    const h = (headingDeg * Math.PI) / 180;
    // Rows: camera right, down, forward, expressed in ENU.
    worldToCam = [Math.cos(h), -Math.sin(h), 0, 0, 0, -1, Math.sin(h), Math.cos(h), 0];
  }
  return mul(worldToCam, VIEWER_TO_ENU);
}

/** Texture coordinates for a viewer-world direction (GLSL mirror in panoShader.ts). */
export function equirectUvRot(d: Vec3, m: Mat3): [number, number] {
  const cx = m[0] * d[0] + m[1] * d[1] + m[2] * d[2];
  const cy = m[3] * d[0] + m[4] * d[1] + m[5] * d[2];
  const cz = m[6] * d[0] + m[7] * d[1] + m[8] * d[2];
  const len = Math.hypot(cx, cy, cz) || 1;
  const lon = Math.atan2(cx, cz);
  const lat = -Math.asin(Math.max(-1, Math.min(1, cy / len)));
  const u = lon / (2 * Math.PI) + 0.5;
  return [u >= 1 ? u - 1 : u, 0.5 - lat / Math.PI];
}
