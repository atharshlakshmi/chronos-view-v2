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

uniform float uSnow;     // settled snow on the ground (Snow look), 0..1

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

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
    float lumP = luma(p);
    float lumLowP = luma(lowP);
    float lumRatio = clamp((lumP + 0.01) / (lumLowP + 0.01), 0.0, 4.0);
    vec3 detailed = lowL * mix(vec3(lumRatio), ratio, 0.4);
    // Where the look is clearly brighter (~0.7° scale) than the photo's detail on the look's
    // tones predicts, the model added something (snow on a ledge, a lit window, an overcast
    // sky): keep the look's own pixels there.
    float midL = luma(textureLod(look, uv, lodFor(look, 512.0)).rgb);
    float midP = luma(textureLod(photo, uv, lodFor(photo, 512.0)).rgb);
    float predicted = midP * (luma(lowL) + 0.01) / (lumLowP + 0.01);
    float added = smoothstep(0.06, 0.2, midL - predicted);
    l = mix(l, detailed, uDetail * (1.0 - added));
  }
  if (uGlow > 0.0) {
    vec3 near = textureLod(look, uv, lodFor(look, 384.0)).rgb;
    vec3 wide = textureLod(look, uv, lodFor(look, 96.0)).rgb;
    l += (lightPart(near) * 0.5 + lightPart(wide) * 0.35) * uGlow;
  }
  return mix(p, l, k);
}

/** Relief of settled snow (0..1) at ground point w (metres). */
float snowHeight(vec2 w) {
  return noise2(w * 0.7) * 0.6 + noise2(w * 2.3 + 17.0) * 0.3 + noise2(w * 7.1 - 5.0) * 0.1;
}

/**
 * Settled snow (Snow look, 12-01). The hosted look is made at ~1.4 px per degree, so its
 * ground comes back flat white once upscaled. The ground and the foot of walls get a
 * snow surface made here, sharp at any zoom: brightness and tracks from the look, relief and
 * shading in world space (stays put while walking), a faint trace of the paving underneath,
 * and sparkle near the camera. Called only in uniform control flow (uSnow, hasGeo).
 */
vec3 settledSnow(vec3 col, sampler2D photo, sampler2D look, float k, vec2 uv, vec3 pos,
                 vec3 centre, float dist, vec3 view, vec3 n) {
  vec2 w = (pos + centre + uOrigin).xz;
  // Only the ground, and a thin drift at the foot of walls, by height above the ground (depth
  // is fitted with the ground 2.2 m below the camera). Depth (1024 px) is too coarse for cars,
  // awnings and ledges: snow drawn on them here steps with every depth texel, so their snow
  // stays the model's own (kept by the "added" rule in panoColour).
  float h = pos.y + 2.2;
  float onGround = 1.0 - smoothstep(0.35, 0.7, abs(h));
  float level = smoothstep(0.45, 0.75, n.y + (noise2(w * 1.7) - 0.5) * 0.3);
  float drift = (1.0 - smoothstep(0.08 + 0.2 * noise2(w * 0.9), 0.3, h)) * step(-0.3, h);
  // Not across depth jumps (a car's edge against the street behind it).
  float jump = smoothstep(0.02, 0.06, fwidth(log(max(dist, 0.1))));
  float cover = max(onGround * level, drift) * (1.0 - jump) * (1.0 - step(400.0, dist));

  vec3 lookMid = textureLod(look, uv, lodFor(look, 256.0)).rgb;
  vec3 lookHere = nadirBlur(look, uv, sampleEquirect(look, uv).rgb);
  float base = clamp(mix(0.82, luma(lookMid), 0.35), 0.6, 0.92);
  // Tracks and slush the model painted: darker than their surroundings at its resolution.
  float track = clamp((luma(lookHere) + 0.02) / (luma(lookMid) + 0.02), 0.55, 1.1);
  // Relief from world-space noise, faded out where one pixel covers more than its features.
  vec2 fw = fwidth(w);
  float foot = max(fw.x, fw.y);
  float fine = 1.0 - smoothstep(0.015, 0.06, foot);
  float mid = 1.0 - smoothstep(0.08, 0.3, foot);
  const float e = 0.03;
  float h0 = snowHeight(w);
  vec2 grad = vec2(snowHeight(w + vec2(e, 0.0)) - h0, snowHeight(w + vec2(0.0, e)) - h0) / e;
  vec3 sn = normalize(vec3(-grad.x * 0.3 * mid, 1.0, -grad.y * 0.3 * mid));
  float shade = 0.78 + 0.22 * dot(sn, normalize(vec3(0.45, 1.0, 0.3)));
  float grain = 1.0 + (noise2(w * 38.0) - 0.5) * 0.07 * fine;
  // The paving under the snow: only a trace of the photo's fine relief.
  vec3 p = sampleEquirect(photo, uv).rgb;
  vec3 lowP = textureLod(photo, uv, lodFor(photo, 256.0)).rgb;
  float paving = pow(clamp((luma(p) + 0.02) / (luma(lowP) + 0.02), 0.3, 3.0), 0.05);
  paving = mix(paving, 1.0, nadirWeight(uv));
  // Sparkle: rare ~1 cm crystals that catch the light from some directions only.
  float glint = step(0.9985, hash12(floor(w * 96.0) + floor(view.xz * 24.0) * 7.0)) * fine;
  vec3 snow = vec3(0.93, 0.96, 1.0) * base * shade * grain * paving * mix(1.0, track, 0.85);
  snow = mix(snow, vec3(0.42, 0.40, 0.38) * base, smoothstep(0.9, 0.65, track) * 0.5);
  snow += glint * 0.3;
  return mix(col, snow, cover * k * uSnow);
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
  if (uSnow > 0.0) {
    col = settledSnow(col, photo, look, k, equirectUv(rot, dir), pos, centre, dist, view, n);
  }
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
