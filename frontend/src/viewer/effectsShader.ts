/**
 * Weather and light effects (Stage 3) as one full-screen pass over the rendered view. Each
 * pixel's world direction comes from the camera, so fog, sky, particles and the sun marker
 * stay fixed in the world while you look around.
 *
 * Distance per pixel: the current pano's depth where it exists (sky = 650 m), else a guess
 * (ground plane 2.2 m below, everything else 60 m). Sky: depth sky label, else bright,
 * bluish pixels above the horizon. Input is linear light (HalfFloat target); the output is
 * converted to the screen's colour space.
 */
import { equirectGlsl } from './panoShader';

export const effectsVertexShader = /* glsl */ `
uniform mat4 uInvProj;
uniform mat3 uCamRot;
varying vec2 vUv;
varying vec3 vRay;
void main() {
  vUv = uv;
  // On a fixed depth plane, view-space points are linear in NDC, so the ray interpolates exactly.
  vec4 v = uInvProj * vec4(position.xy, 1.0, 1.0);
  vRay = uCamRot * (v.xyz / v.w);
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const effectsFragmentShader = /* glsl */ `
${equirectGlsl}
uniform sampler2D uScene;
uniform sampler2D uDepth;
uniform float uHasDepth;
uniform mat3 uRotA;
uniform float uTime;
uniform vec2 uResolution;
uniform float uFog;
uniform vec3 uFogColor;
uniform float uRain;
uniform float uSnow;
uniform float uExposure;
uniform float uSaturation;
uniform float uContrast;
uniform vec3 uTint;
uniform vec3 uSkyTop;
uniform vec3 uSkyHorizon;
uniform float uSkyAmount;
uniform float uStars;
uniform vec3 uSunDir;
uniform float uSunMarker;
uniform float uSunGlow;
varying vec2 vUv;
varying vec3 vRay;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

// Falling streaks on a (azimuth, elevation) grid; n columns around the horizon (seamless).
float rainLayer(vec2 ae, float n, float speed, float seed) {
  vec2 p = vec2(ae.x * n / (2.0 * PI), ae.y * n / (2.0 * PI) * 0.18 + uTime * speed);
  vec2 cell = floor(p);
  vec2 f = fract(p);
  float h = hash12(cell + seed);
  if (h < 0.45) return 0.0;
  float x = abs(f.x - fract(h * 17.0) * 0.8 - 0.1);
  float y = fract(f.y + h * 5.0);
  float len = 0.35 + 0.4 * fract(h * 31.0);
  // Pixel size from elevation: azimuth jumps by 2π at the seam, which would smear fwidth.
  float w = fwidth(ae.y) * n / (2.0 * PI) * 0.8 + 0.015;
  return (1.0 - smoothstep(0.0, w, x)) * smoothstep(0.0, 0.06, y) * (1.0 - smoothstep(len - 0.1, len, y));
}

float snowLayer(vec2 ae, float n, float speed, float seed) {
  vec2 p = ae * n / (2.0 * PI);
  p.y += uTime * speed;
  p.x += sin(uTime * 0.7 + p.y * 1.7 + seed) * 0.25;
  vec2 cell = floor(p);
  vec2 f = fract(p) - 0.5;
  float h = hash12(cell + seed);
  if (h < 0.35) return 0.0;
  vec2 c = vec2(fract(h * 13.0), fract(h * 29.0)) * 0.6 - 0.3;
  float r = 0.035 + 0.055 * fract(h * 7.0);
  float aa = fwidth(ae.y) * n / (2.0 * PI) + 0.01;
  return 1.0 - smoothstep(r - aa, r + aa, length(f - c));
}

void main() {
  vec3 dir = normalize(vRay);
  vec3 c = texture2D(uScene, vUv).rgb;
  float elev = dir.y;

  float dist;
  float sky;
  if (uHasDepth > 0.5) {
    dist = texture(uDepth, equirectUv(uRotA, dir)).r;
    sky = smoothstep(450.0, 620.0, dist);
  } else {
    dist = elev < -0.03 ? min(2.2 / -elev, 60.0) : 60.0;
    float bright = smoothstep(0.25, 0.6, luma(c));
    float bluish = smoothstep(-0.05, 0.08, c.b - c.r);
    sky = smoothstep(0.03, 0.2, elev) * bright * max(bluish, smoothstep(0.6, 0.85, luma(c)));
    if (sky > 0.5) dist = 650.0;
  }

  // Sky gradient, keeping the photo's cloud texture as brightness variation.
  if (uSkyAmount > 0.0) {
    float t = pow(clamp(elev, 0.0, 1.0), 0.6);
    vec3 grad = mix(uSkyHorizon, uSkyTop, t);
    float texture_ = clamp(luma(c) / 0.6, 0.4, 1.4);
    vec3 skyCol = grad * mix(1.0, texture_, 0.5);
    float glowAt = pow(max(dot(dir, uSunDir), 0.0), 6.0);
    skyCol += uSkyHorizon * glowAt * 0.6 * uSunGlow;
    c = mix(c, skyCol, sky * uSkyAmount);
  }
  if (uStars > 0.0) {
    vec2 g = vec2(atan(dir.x, -dir.z), asin(clamp(elev, -1.0, 1.0))) * 180.0;
    float h = hash12(floor(g));
    float star = step(0.996, h) * (1.0 - smoothstep(0.0, 0.35, length(fract(g) - 0.5)));
    c += vec3(star * uStars * sky * smoothstep(0.05, 0.3, elev));
  }

  // Grade the scene (the sky above was already given its final colour).
  vec3 graded = c * uExposure * uTint;
  graded = mix(vec3(luma(graded)), graded, uSaturation);
  graded = 0.18 * pow(max(graded, vec3(0.0)) / 0.18, vec3(uContrast));
  c = mix(graded, c, sky * uSkyAmount);

  // Low-sun glow around the sun's direction.
  if (uSunGlow > 0.0) {
    float d = max(dot(dir, uSunDir), 0.0);
    vec3 warm = vec3(1.0, 0.68, 0.38);
    c += warm * uSunGlow * (pow(d, 400.0) * 2.0 + pow(d, 12.0) * 0.2) * mix(0.35, 1.0, sky);
  }

  if (uFog > 0.0) {
    // Density per metre: fog = 1 gives ~25 m visibility; the sky fades to fog colour.
    float k = uFog * uFog * 0.12;
    float f = 1.0 - exp(-k * dist);
    f = max(f, sky * uFog * 0.9);
    c = mix(c, uFogColor, f);
  }

  vec2 ae = vec2(atan(dir.x, -dir.z), asin(clamp(elev, -1.0, 1.0)));
  float poleFade = 1.0 - smoothstep(0.75, 0.95, abs(elev));
  if (uRain > 0.0) {
    float r = rainLayer(ae, 360.0, 2.4, 0.0) * 0.55
            + rainLayer(ae, 220.0, 1.8, 7.0) * 0.75
            + rainLayer(ae, 130.0, 1.2, 13.0);
    c = mix(c, vec3(0.82, 0.85, 0.9) * max(uExposure, 0.35), clamp(r * uRain * 0.45 * poleFade, 0.0, 1.0));
  }
  if (uSnow > 0.0) {
    float s = snowLayer(ae, 260.0, 0.35, 0.0) * 0.6
            + snowLayer(ae, 160.0, 0.25, 5.0) * 0.85
            + snowLayer(ae, 120.0, 0.17, 11.0);
    c = mix(c, vec3(0.95) * max(uExposure, 0.4), clamp(s * uSnow * poleFade, 0.0, 1.0));
  }

  // Sun marker: a ring 2.5° across (dashed when the sun is below the horizon).
  if (uSunMarker > 0.5) {
    float a = degrees(acos(clamp(dot(dir, uSunDir), -1.0, 1.0)));
    float aa = fwidth(a) * 1.2;
    float ring = 1.0 - smoothstep(0.18, 0.18 + aa, abs(a - 2.5));
    float dot_ = 1.0 - smoothstep(0.35, 0.35 + aa, a);
    vec3 axis = normalize(cross(uSunDir, vec3(0.0, 1.0, 0.0)) + vec3(1e-5));
    float ang = atan(dot(dir - uSunDir, cross(axis, uSunDir)), dot(dir - uSunDir, axis));
    float dash = uSunDir.y < 0.0 ? step(0.0, sin(ang * 8.0)) : 1.0;
    float m = max(ring * dash, dot_);
    c = mix(c, vec3(1.0, 0.82, 0.2), m * 0.95);
  }

  gl_FragColor = vec4(c, 1.0);
  #include <colorspace_fragment>
}
`;
