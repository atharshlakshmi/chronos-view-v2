/**
 * Carrying a look across a walking step (12-01). Neighbouring panos' looks are made apart
 * (or borrowed from each other) and still differ a little; swapping one for the other
 * mid-step reads as a flicker. Instead, the pano being walked to first shows the *previous*
 * pano's look wherever the previous pano saw the same surface (its depth agrees with the
 * distance to the point), and its own look only where the previous pano saw nothing. After
 * arrival the carried look fades out over CARRY_FADE_MS, so the own look settles in instead
 * of swapping. The camera rig of the previous pano is never carried.
 *
 * Needs equirectGlsl, equirectSampleGlsl and lookGlsl (nadirWeight) first. Fragment only.
 * uCarryK > 0 only when a carry is set up, so branches on it stay uniform.
 */
export const carryGlsl = /* glsl */ `
uniform sampler2D uCarryLook;   // the previous pano's look
uniform sampler2D uCarryDepth;  // its depth (metres)
uniform sampler2D uCarryRig;    // its camera rig mask
uniform float uCarryHasRig;
uniform mat3 uCarryRot;         // viewer world -> its camera frame
uniform vec3 uCarryPos;         // its centre, in the frame of the point given
uniform float uCarryScale;      // its depth scale (depthAgree.ts)
uniform float uCarryK;          // weight of the carried look (0 = off)

/** The previous pano's look at world point p (rgb) and how surely it saw p (a). */
vec4 carriedLook(vec3 p) {
  vec3 r = p - uCarryPos;
  float dist = max(length(r), 1e-4);
  vec2 uv = equirectUv(uCarryRot, r / dist);
  float d = textureLod(uCarryDepth, uv, 0.0).r;
  float sky = step(600.0, d);
  if (d < 600.0) d *= uCarryScale;
  float agree = 1.0 - smoothstep(0.08, 0.2, abs(dist / max(d, 0.05) - 1.0));
  // Sky: seen when both call it sky (the point is far away too).
  float seen = mix(agree * (1.0 - step(600.0, dist)), step(300.0, dist), sky);
  float rig = nadirWeight(uv);
  if (uCarryHasRig > 0.5) rig = max(rig, textureLod(uCarryRig, uv, 0.0).r);
  seen *= 1.0 - rig;
  return vec4(sampleEquirect(uCarryLook, uv).rgb, seen);
}
`;

/** How long the carried look takes to give way to the pano's own look after arrival. */
export const CARRY_FADE_MS = 1100;
