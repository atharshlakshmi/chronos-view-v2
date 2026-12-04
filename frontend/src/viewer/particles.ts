/**
 * Falling snow or rain drawn in 3D around the camera (part of a look's effects, 11-29).
 * Each particle has a fixed place in a box that wraps around the camera, so flakes keep their
 * place in the world while you walk (real parallax), and a particle behind a building, by
 * the current pano's depth, is not drawn.
 *
 * Snow (Stage 5b): flakes vary in size and speed, drift in slow gusts and swirl a little, and
 * the ones right in front of the lens are big, soft and out of focus. Rain is faint, since
 * the hosted looks already paint rain into the picture.
 */
import {
  BufferAttribute,
  BufferGeometry,
  Matrix3,
  NormalBlending,
  Points,
  Scene,
  ShaderMaterial,
  Texture,
  Vector3,
} from 'three';
import { equirectGlsl } from './panoShader';

export type ParticleKind = 'snow' | 'rain';

interface KindParams {
  count: number;
  /** Fall velocity, m/s (viewer frame, y up). */
  velocity: [number, number, number];
  /** Sideways drift amplitude, metres. */
  sway: number;
  /** Point size at 1 m, in drawing-buffer pixels per 1000 px of screen height. */
  size: number;
  /** Linear colour and opacity. */
  colour: [number, number, number];
  opacity: number;
}

const KINDS: Record<ParticleKind, KindParams> = {
  snow: {
    count: 6000,
    velocity: [0.15, -0.85, 0.05],
    sway: 0.35,
    size: 13,
    colour: [0.93, 0.95, 0.98],
    opacity: 0.85,
  },
  rain: {
    count: 5000,
    velocity: [0.4, -7.5, 0.15],
    sway: 0,
    size: 42,
    colour: [0.62, 0.66, 0.72],
    opacity: 0.24,
  },
};

/** The box of particles around the camera, metres (x, y, z) and its centre height. */
const BOX: [number, number, number] = [26, 12, 26];
const BOX_CENTRE_Y = 2.5;

const vertexShader = /* glsl */ `
attribute vec4 seed;
uniform float uTime;
uniform vec3 uCamPos;
uniform vec3 uOrigin;   // world position of the current pano (the viewer re-centres each step)
uniform vec3 uBox;
uniform float uCentreY;
uniform vec3 uVel;
uniform float uSway;
uniform float uSize;
uniform float uScreenH;
uniform float uRain;
varying float vFade;
varying float vSoft;
varying float vSize;
varying vec3 vWorld;

void main() {
  float speed = 0.75 + 0.5 * seed.w;
  vec3 p = seed.xyz * uBox + uVel * speed * uTime;
  float size = uSize;
  vSoft = 0.0;
  if (uRain < 0.5) {
    // Flakes: mostly small, a few large (which also fall a little faster).
    float big = seed.w * seed.w;
    size *= 0.55 + 1.5 * big;
    p.y -= big * 0.25 * uTime;
    // Slow gusts push all flakes together, and each flake swirls on its own.
    float gust = sin(uTime * 0.17) * 1.6 + sin(uTime * 0.071 + 1.3) * 2.4;
    p.x += gust * (0.8 + 0.4 * seed.w);
    p.z += gust * 0.35;
    p.x += sin(uTime * (0.6 + seed.w) + seed.w * 23.0) * uSway;
    p.z += cos(uTime * (0.45 + seed.y) + seed.w * 17.0) * uSway;
  }
  vec3 centre = uCamPos + vec3(0.0, uCentreY, 0.0);
  // The flakes live in absolute world space: when the viewer re-centres on the new pano at
  // the end of a step, they stay where they were instead of jumping by the step (12-01).
  vec3 rel = mod(p - (centre + uOrigin) + uBox * 0.5, uBox) - uBox * 0.5;
  vec3 world = centre + rel;
  vec4 mv = viewMatrix * vec4(world, 1.0);
  gl_Position = projectionMatrix * mv;
  float dist = max(-mv.z, 0.05);
  float edge = 1.0 - smoothstep(uBox.x * 0.32, uBox.x * 0.48, length(rel.xz));
  if (uRain > 0.5) {
    gl_PointSize = clamp(size * uScreenH / 1000.0 / dist, 1.0, 96.0);
    // Fade at the box edge (no popping as particles wrap) and right at the lens.
    vFade = edge * smoothstep(0.25, 0.9, dist);
  } else {
    // Out of focus close to the lens: bigger, softer and fainter, not cut off.
    vSoft = 1.0 - smoothstep(0.5, 1.8, dist);
    gl_PointSize = clamp(size * uScreenH / 1000.0 / dist, 1.0, 72.0);
    vFade = edge * smoothstep(0.1, 0.35, dist) * mix(1.0, 0.35, vSoft);
  }
  vSize = gl_PointSize;
  vWorld = world;
}
`;

const fragmentShader = /* glsl */ `
${equirectGlsl}
uniform sampler2D uDepth;
uniform float uHasDepth;
uniform mat3 uRot;
uniform vec3 uPanoPos;
uniform vec3 uColour;
uniform float uOpacity;
uniform float uRain;
varying float vFade;
varying float vSoft;
varying float vSize;
varying vec3 vWorld;

void main() {
  vec2 pc = gl_PointCoord - 0.5;
  float a;
  if (uRain > 0.5) {
    // A thin vertical streak (rain falls nearly straight down on a level view), at least
    // ~1.5 px wide: far streaks fade instead of flickering below a pixel (Stage 5c).
    float w = max(0.06, 1.6 / vSize);
    float thin = clamp(vSize * 0.06 / 1.6, 0.0, 1.0);
    a = (1.0 - smoothstep(w * 0.3, w, abs(pc.x))) * (1.0 - smoothstep(0.25, 0.5, abs(pc.y)))
      * mix(0.5, 1.0, thin);
  } else {
    a = 1.0 - smoothstep(mix(0.18, 0.0, vSoft), 0.5, length(pc));
  }
  if (uHasDepth > 0.5) {
    vec3 rel = vWorld - uPanoPos;
    float d = texture2D(uDepth, equirectUv(uRot, normalize(rel))).r;
    a *= 1.0 - smoothstep(0.92, 1.0, length(rel) / max(d, 0.1));
  }
  a *= vFade * uOpacity;
  if (a < 0.004) discard;
  gl_FragColor = vec4(uColour, a);
  #include <colorspace_fragment>
}
`;

export class WeatherParticles {
  readonly scene = new Scene();
  private kind: ParticleKind | null = null;
  private points: Points<BufferGeometry, ShaderMaterial> | null = null;
  private readonly start = performance.now();

  get active(): boolean {
    return this.kind !== null;
  }

  set(kind: ParticleKind | null): void {
    if (kind === this.kind) return;
    this.dispose();
    this.kind = kind;
    if (!kind) return;
    const k = KINDS[kind];
    const seeds = new Float32Array(k.count * 4);
    // Deterministic (a look's rain looks the same each time).
    let s = 12345;
    const rnd = (): number => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
    for (let i = 0; i < seeds.length; i++) seeds[i] = rnd();
    const geometry = new BufferGeometry();
    geometry.setAttribute('seed', new BufferAttribute(seeds, 4));
    // Positions are made in the shader; three still wants a position attribute for counts.
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(k.count * 3), 3));
    const material = new ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        uTime: { value: 0 },
        uCamPos: { value: new Vector3() },
        uOrigin: { value: new Vector3() },
        uBox: { value: new Vector3(...BOX) },
        uCentreY: { value: BOX_CENTRE_Y },
        uVel: { value: new Vector3(...k.velocity) },
        uSway: { value: k.sway },
        uSize: { value: k.size },
        uScreenH: { value: 1000 },
        uRain: { value: kind === 'rain' ? 1 : 0 },
        uDepth: { value: null },
        uHasDepth: { value: 0 },
        uRot: { value: new Matrix3() },
        uPanoPos: { value: new Vector3() },
        uColour: { value: new Vector3(...k.colour) },
        uOpacity: { value: k.opacity },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: NormalBlending,
    });
    this.points = new Points(geometry, material);
    this.points.frustumCulled = false;
    this.scene.add(this.points);
  }

  /** Per frame: camera position, the current pano's depth (or null) and the look's weight. */
  update(o: {
    camPos: Vector3;
    /** World position of the current pano (PanoViewer.origin). */
    origin: Vector3;
    screenHeight: number;
    depth: Texture | null;
    rot: Matrix3;
    weight: number;
  }): void {
    if (!this.points || !this.kind) return;
    const u = this.points.material.uniforms;
    u.uTime!.value = (performance.now() - this.start) / 1000;
    (u.uCamPos!.value as Vector3).copy(o.camPos);
    (u.uOrigin!.value as Vector3).copy(o.origin);
    u.uScreenH!.value = o.screenHeight;
    u.uDepth!.value = o.depth;
    u.uHasDepth!.value = o.depth ? 1 : 0;
    (u.uRot!.value as Matrix3).copy(o.rot);
    u.uOpacity!.value = KINDS[this.kind].opacity * Math.min(1, Math.max(0, o.weight));
    this.points.visible = o.weight > 0.01;
  }

  dispose(): void {
    if (!this.points) return;
    this.scene.remove(this.points);
    this.points.geometry.dispose();
    this.points.material.dispose();
    this.points = null;
    this.kind = null;
  }
}
