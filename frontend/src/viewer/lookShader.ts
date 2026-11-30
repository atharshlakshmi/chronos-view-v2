/**
 * Shared GLSL for showing a look *over* the photo instead of in place of it (11-29).
 *
 *  - Detail transfer: the look's broad tones (a low mip level, ~3° per texel) times the
 *    photo's fine detail (photo / its own low mip level), so windows, signs and textures stay
 *    those of the real street. uDetail blends from the look as made (0) to that (1).
 *  - Depth effects, faded with the look: fog by real distance (towards the look's own
 *    horizon colour in that direction) and wet ground (darker, with puddles reflecting the
 *    street above them).
 *  - Nadir: the camera rig (car, cyclist) under each pano is blurred away.
 *
 * Needs equirectGlsl and equirectSampleGlsl first (panoShader.ts). Fragment shaders only.
 */
export const lookGlsl = /* glsl */ `
uniform float uDetail;   // 0 = the look as generated, 1 = photo detail on the look's tones
uniform vec4 uFx;        // x = fog density (1/m), y = wet ground 0..1, z = time (s), w = rain ripples 0..1
uniform vec4 uAtmo;      // x = weather on the plain photo 0..1, y = unused, z = saturation, w = brightness
uniform float uSnow;     // snow on the ground and flat surfaces, 0..1
uniform vec3 uAtmoTint;  // grade tint, linear light
uniform vec4 uAtmoSky;   // rgb = overcast sky colour, a = how far the sky is replaced
uniform vec3 uFogTint;   // multiplies the look's horizon colour
uniform float uNadir;    // 1 = blur the camera rig below the pano
uniform vec3 uOrigin;    // world position of the current pano (keeps puddles in place)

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
  return mix(p, l, k);
}

/** Look (when there is one) or photo, at a low mip level: the colour of the air in a direction. */
vec3 airColour(sampler2D photo, sampler2D look, float hasLook, vec2 uv, float width) {
  return hasLook > 0.5 ? textureLod(look, uv, lodFor(look, width)).rgb
                       : textureLod(photo, uv, lodFor(photo, width)).rgb;
}

/**
 * Weather for one pano's sample: an instant grade on the plain photo (uAtmo, shown until or
 * without an ML look), then fog and wet ground. With a look on screen only fog and wet
 * ground are added, weighted by the look (k); without one, by uAtmo.x. dir: from the pano
 * centre; pos: surface point relative to the pano centre (metres); centre: the pano centre
 * (step frame); dist: from the camera; view: unit camera ray; n: surface normal (facing the
 * camera). hasLook and hasGeo (depth known) must be uniform.
 */
vec3 weatherFx(vec3 col, sampler2D photo, sampler2D look, float hasLook, float k, mat3 rot,
               vec3 dir, vec3 pos, vec3 centre, float dist, vec3 view, vec3 n, float hasGeo) {
  if (hasLook < 0.5 && uAtmo.x <= 0.0) return col;
  // The grade covers whatever the look doesn't (all of the photo, then less as the look fades in).
  float gradeW = hasLook > 0.5 ? uAtmo.x * (1.0 - k) : uAtmo.x;
  float a = hasLook > 0.5 ? max(k, uAtmo.x) : uAtmo.x;
  if (uAtmo.x > 0.0) {
    // Colour grade (saturation, brightness, tint), then the sky towards an overcast tone.
    float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
    vec3 g = mix(vec3(lum), col, uAtmo.z) * uAtmo.w * uAtmoTint;
    if (hasGeo > 0.5 && uAtmoSky.w > 0.0) {
      float sky = smoothstep(420.0, 560.0, dist);
      float horizon = 1.0 - clamp(dir.y, 0.0, 1.0);
      vec3 sc = uAtmoSky.rgb * (0.8 + 0.4 * horizon) * (0.75 + 0.5 * lum);
      g = mix(g, sc, sky * uAtmoSky.w);
    }
    if (uSnow > 0.0) {
      // Patchy snow on the ground (by direction: depth normals are noisy) and on flat surfaces.
      float flat_ = hasGeo > 0.5 ? smoothstep(0.7, 0.9, n.y) : 0.0;
      float down = smoothstep(-0.04, -0.2, dir.y);
      vec2 w = (pos + centre + uOrigin).xz;
      float patch_ = smoothstep(0.25, 0.6, noise2(w * 0.5) * 0.6 + noise2(w * 2.3) * 0.4);
      float upward = hasGeo > 0.5 ? smoothstep(0.55, 0.85, n.y) : 0.6;
      float cover = max(down * upward, flat_) * mix(0.35, 1.0, patch_) * uSnow;
      vec3 white = vec3(0.7, 0.76, 0.84) * (0.45 + 1.1 * lum);
      g = mix(g, white, cover * 0.6);
    }
    col = mix(col, g, gradeW);
  }
  if (hasGeo < 0.5) {
    // No depth yet: haze that thickens towards the horizon, and a gently darker ground.
    float ground = smoothstep(-0.02, -0.35, dir.y);
    if (uFx.y > 0.0) {
      vec3 sky = airColour(photo, look, hasLook,
                           equirectUv(rot, normalize(vec3(dir.x, abs(dir.y) + 0.15, dir.z))), 32.0);
      col = mix(col * (1.0 - 0.25 * ground * uFx.y * a), sky, 0.12 * ground * uFx.y * a);
    }
    if (uFx.x > 0.0) {
      vec3 horizon = airColour(photo, look, hasLook, equirectUv(rot, normalize(vec3(dir.x, 0.06, dir.z))), 32.0) * uFogTint;
      float haze = 1.0 - exp(-uFx.x * 90.0 * (1.0 - 0.75 * smoothstep(0.0, 0.6, abs(dir.y))));
      col = mix(col, horizon, haze * a);
    }
    return col;
  }
  if (uFx.y > 0.0) {
    vec2 w = (pos + centre + uOrigin).xz;
    // Depth normals are noisy (blocky puddles): the ground is judged by direction and
    // reflects with a mostly-up normal; the depth normal only trims walls and cars.
    float down = smoothstep(-0.04, -0.2, dir.y);
    float ground = down * mix(0.5, 1.0, smoothstep(0.5, 0.85, n.y)) * uFx.y;
    n = normalize(mix(n, vec3(0.0, 1.0, 0.0), 0.85 * down));
    float puddle = smoothstep(0.42, 0.68, noise2(w * 0.32) * 0.7 + noise2(w * 1.1) * 0.3);
    vec3 r = reflect(view, n);
    vec2 ripple = vec2(noise2(w * 3.0 + uFx.z * 1.7), noise2(w.yx * 3.0 - uFx.z * 1.3)) - 0.5;
    r.xz += ripple * 0.02 * uFx.w;
    r.y = max(r.y, 0.02);
    // Where the reflected ray meets the street: about a facade's distance away.
    vec3 target = pos + normalize(r) * 18.0;
    vec3 refl = panoColour(photo, look, hasLook, k, equirectUv(rot, normalize(target)));
    refl = mix(refl, refl * uAtmo.w * uAtmoTint, gradeW);
    float fresnel = 0.04 + 0.96 * pow(1.0 - clamp(dot(-view, n), 0.0, 1.0), 5.0);
    float wet = ground * a;
    col *= 1.0 - 0.32 * wet;
    col = mix(col, refl, wet * mix(0.1, 0.6, puddle) * (0.35 + 0.65 * fresnel));
  }
  if (uFx.x > 0.0) {
    vec3 horizon = airColour(photo, look, hasLook, equirectUv(rot, normalize(vec3(dir.x, 0.06, dir.z))), 8.0) * uFogTint;
    horizon = mix(horizon, uAtmoSky.rgb * 1.1, 0.8 * uAtmoSky.w * gradeW);
    float f = 1.0 - exp(-uFx.x * min(dist, 350.0));
    // Sky already got its overcast tone: no per-column fog colour on it (vertical stripes).
    f *= 1.0 - smoothstep(420.0, 560.0, dist) * uAtmoSky.w * gradeW;
    col = mix(col, horizon, f * a);
  }
  return col;
}
`;
