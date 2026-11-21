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

/**
 * Stand-in scene used while walking between panos (no real depth until Stage 4): a ground
 * plane `cameraHeight` below each pano centre and a vertical cylinder of "facades" of
 * `radius`, open above `capHeight` (sky stays at infinity).
 */
export interface ProxyScene {
  cameraHeight: number;
  radius: number;
  capHeight: number;
}

export const DEFAULT_PROXY: ProxyScene = { cameraHeight: 2.2, radius: 12, capHeight: 14 };

/**
 * Direction from pano centre `p` to where the ray (ro, rd) hits the proxy scene; sampling the
 * pano along it re-projects the image as seen from `ro`. When ro === p it is parallel to rd,
 * so a pano is exact at its own position. GLSL mirror: proxyDir() in panoShader.ts.
 */
export function proxyDirection(ro: Vec3, rd: Vec3, p: Vec3, s: ProxyScene = DEFAULT_PROXY): Vec3 {
  const o: Vec3 = [ro[0] - p[0], ro[1] - p[1], ro[2] - p[2]];
  let t = Infinity;
  if (rd[1] < -1e-6) {
    const tg = (-s.cameraHeight - o[1]) / rd[1];
    if (tg > 0) t = tg;
  }
  const a = rd[0] * rd[0] + rd[2] * rd[2];
  if (a > 1e-9) {
    const b = o[0] * rd[0] + o[2] * rd[2];
    const c = o[0] * o[0] + o[2] * o[2] - s.radius * s.radius;
    const disc = b * b - a * c;
    if (disc >= 0) {
      const tc = (-b + Math.sqrt(disc)) / a;
      if (tc > 0 && tc < t) t = o[1] + tc * rd[1] <= s.capHeight ? tc : Infinity;
    }
  }
  if (!Number.isFinite(t)) return rd;
  return [o[0] + t * rd[0], o[1] + t * rd[1], o[2] + t * rd[2]];
}

/** Rotation about the world up axis that adds `deg` to a direction's compass yaw. */
export function yawRotation(deg: number): Mat3 {
  const s = (deg * Math.PI) / 180;
  const c = Math.cos(s);
  const n = Math.sin(s);
  return [c, 0, -n, 0, 1, 0, n, 0, c];
}

/**
 * panoRotation plus a yaw correction (Stage 2 year alignment): the pano is sampled as if the
 * world had turned by `yawOffsetDeg`, i.e. content seen at world yaw ψ + offset shows at ψ.
 */
export function correctedPanoRotation(
  headingDeg: number,
  rotation: [number, number, number] | undefined,
  yawOffsetDeg = 0,
): Mat3 {
  const m = panoRotation(headingDeg, rotation);
  return yawOffsetDeg ? mul(m, yawRotation(yawOffsetDeg)) : m;
}
