/**
 * Shared GLSL for showing a look *over* the photo instead of in place of it (11-29).
 *
 *  - Detail transfer: the look's broad tones (a low mip level, ~3° per texel) times the
 *    photo's fine detail (photo / its own low mip level), so windows, signs and textures stay
 *    those of the real street. uDetail blends from the look as made (0) to that (1).
 *  - Depth effects, faded with the look: fog by real distance (towards the look's own
 *    horizon colour in that direction) and wet ground (darker, with puddles reflecting the
 *    street above them).
 *  - Glow (Stage 5b): bright, saturated light in the look (neon, lamps, lit windows) bleeds
 *    into its surroundings, from two blurred levels of the look (a cheap bloom in pano space).
 *  - Nadir: the camera rig (car, cyclist) under each pano is blurred away.
 *
 * Needs equirectGlsl and equirectSampleGlsl first (panoShader.ts). Fragment shaders only.
 */
export const lookGlsl = /* glsl */ `
uniform float uDetail;   // 0 = the look as generated, 1 = photo detail on the look's tones
uniform vec4 uFx;        // x = fog density (1/m), y = wet ground 0..1, z = time (s), w = rain ripples 0..1
uniform vec3 uFogTint;   // multiplies the look's horizon colour
uniform float uNadir;    // 1 = blur the camera rig below the pano
uniform vec3 uOrigin;    // world position of the current pano (keeps puddles in place)
uniform float uGlow;     // glow around the look's bright lights, 0..1

float lodFor(sampler2D t, float targetWidth) {
  return max(0.0, log2(float(textureSize(t, 0).x) / targetWidth));
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
             mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}

/** The part of a (blurred) colour that is bright light: neon and lamps, not white walls. */
vec3 lightPart(vec3 c) {
  float hi = max(c.r, max(c.g, c.b));
  float lo = min(c.r, min(c.g, c.b));
  float sat = (hi - lo) / max(hi, 1e-3);
  return c * smoothstep(0.22, 0.6, hi) * mix(0.45, 1.0, smoothstep(0.2, 0.6, sat));
}

/** 0..1: how much of this texel is the camera rig (v near 1 = straight down in the pano). */
float nadirWeight(vec2 uv) {
  return uNadir * smoothstep(0.80, 0.875, uv.y);
}

vec3 nadirBlur(sampler2D t, vec2 uv, vec3 c) {
  float k = nadirWeight(uv);
  if (k <= 0.0) return c;
  return mix(c, textureLod(t, vec2(uv.x, min(uv.y, 0.86)), lodFor(t, 48.0)).rgb, k);
}

/**
 * Photo, or the look over it with weight k. hasLook must be uniform (the samplers inside use
 * derivatives); k may vary per pixel (the reveal).
 */
vec3 panoColour(sampler2D photo, sampler2D look, float hasLook, float k, vec2 uv) {
  vec3 p = nadirBlur(photo, uv, sampleEquirect(photo, uv).rgb);
  if (hasLook < 0.5) return p;
  vec3 l = nadirBlur(look, uv, sampleEquirect(look, uv).rgb);
  if (uDetail > 0.0) {
    vec3 lowP = textureLod(photo, uv, lodFor(photo, 128.0)).rgb;
    vec3 lowL = textureLod(look, uv, lodFor(look, 128.0)).rgb;
    // Multiplicative detail (additive in log light): texture survives a change of brightness.
    vec3 ratio = clamp((p + 0.01) / (lowP + 0.01), 0.0, 4.0);
    float lumP = dot(p, vec3(0.2126, 0.7152, 0.0722));
    float lumLowP = dot(lowP, vec3(0.2126, 0.7152, 0.0722));
    float lumRatio = clamp((lumP + 0.01) / (lumLowP + 0.01), 0.0, 4.0);
    vec3 detailed = lowL * mix(vec3(lumRatio), ratio, 0.4);
    l = mix(l, detailed, uDetail);
  }
  if (uGlow > 0.0) {
    vec3 near = textureLod(look, uv, lodFor(look, 384.0)).rgb;
    vec3 wide = textureLod(look, uv, lodFor(look, 96.0)).rgb;
    l += (lightPart(near) * 0.5 + lightPart(wide) * 0.35) * uGlow;
  }
  return mix(p, l, k);
}

/**
 * Fog and wet ground for one pano's sample. dir: from the pano centre; pos: surface point
 * relative to the pano centre (metres); centre: the pano centre (step frame); dist: from the camera; view: unit camera ray;
 * n: surface normal (unit, facing the camera); k: the look's weight. hasLook and hasGeo
 * (depth known) must be uniform.
 */
vec3 weatherFx(vec3 col, sampler2D photo, sampler2D look, float hasLook, float k, mat3 rot,
               vec3 dir, vec3 pos, vec3 centre, float dist, vec3 view, vec3 n, float hasGeo) {
  if (hasLook < 0.5 || hasGeo < 0.5) return col;
  if (uFx.y > 0.0) {
    vec2 w = (pos + centre + uOrigin).xz;
    float ground = smoothstep(0.72, 0.9, n.y) * step(dir.y, -0.02) * uFx.y;
    float puddle = smoothstep(0.42, 0.68, noise2(w * 0.32) * 0.7 + noise2(w * 1.1) * 0.3);
    vec3 r = reflect(view, n);
    vec2 ripple = vec2(noise2(w * 4.0 + uFx.z * 1.7), noise2(w.yx * 4.0 - uFx.z * 1.3)) - 0.5;
    r.xz += ripple * 0.06 * uFx.w;
    r.y = max(r.y, 0.02);
    // Where the reflected ray meets the street: about a facade's distance away.
    vec3 target = pos + normalize(r) * 18.0;
    vec3 refl = panoColour(photo, look, hasLook, k, equirectUv(rot, normalize(target)));
    float fresnel = 0.04 + 0.96 * pow(1.0 - clamp(dot(-view, n), 0.0, 1.0), 5.0);
    float wet = ground * k;
    col *= 1.0 - 0.32 * wet;
    col = mix(col, refl, wet * mix(0.12, 0.85, puddle) * (0.35 + 0.65 * fresnel));
  }
  if (uFx.x > 0.0) {
    vec3 h = normalize(vec3(dir.x, 0.06, dir.z));
    // The horizon colour blurred over ~45° (lod for 8 px): a sharp column (a billboard on the
    // horizon) would otherwise tint the whole sky above it in a hard vertical strip.
    vec3 horizon = textureLod(look, equirectUv(rot, h), lodFor(look, 8.0)).rgb * uFogTint;
    // Capped at 120 m: the sky (and anything far) is veiled, never replaced by the fog.
    float f = (1.0 - exp(-uFx.x * min(dist, 120.0))) * 0.85;
    col = mix(col, horizon, f * k);
  }
  return col;
}
`;
