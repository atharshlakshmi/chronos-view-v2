/**
 * Depth-warp rendering (Stage 4). Each pano becomes a real 3D surface: a unit sphere whose
 * vertices are pushed out to the pano's metric depth around the pano's SfM position. Seen
 * from its own centre the mesh reproduces the pano exactly; from anywhere else it shows
 * true parallax. Both panos of a step are rendered from the moving camera into their own
 * targets and blended.
 *
 * Depth edges (a lamp post in front of a facade) become long "rubber sheet" triangles. The
 * vertex shader measures the log-depth jump to neighbouring texels; such fragments get a low
 * weight, so the other pano (which usually sees behind the object) fills in there.
 *
 * Blending (11-29): each target also stores the surface's distance from the camera and an
 * angle weight (how close the pano's ray to the surface is to the camera's ray, as in
 * unstructured lumigraph rendering). The composite gives a soft depth test (a surface hidden
 * behind the other pano's solid surface drops out) and favours the pano that saw a point
 * most nearly from where the camera is, so near objects stop doubling mid-step. The camera
 * rig (the rider, bike or car under each pano: rig.png from the backend, else just the
 * bottom of the pano) gets almost no weight, so the other pano covers the street there;
 * otherwise the next pano's rider is painted onto the street ahead.
 */
import { carryGlsl } from './carryShader';
import { lookGlsl } from './lookShader';
import { equirectGlsl, equirectSampleGlsl } from './panoShader';

export const depthMeshVertexShader = /* glsl */ `
${equirectGlsl}
uniform sampler2D uDepth;   // metres, R32F, same layout as the equirect
uniform mat3 uRot;          // viewer world -> pano camera frame
uniform vec3 uPos;          // pano centre (viewer world, metres)
uniform vec2 uTexel;        // 1 / depth size
uniform float uScale;       // depth scale that makes the two panos agree (depthAgree.ts)
varying vec3 vWorld;
varying float vEdge;

float depthAt(vec2 uv) { return max(textureLod(uDepth, uv, 0.0).r, 0.05); }

void main() {
  vec3 dir = normalize(position);
  vec2 uv = equirectUv(uRot, dir);
  float d = depthAt(uv);
  vec2 o = uTexel * 1.5;
  float ld = log(d);
  vEdge = max(
    max(abs(log(depthAt(uv + vec2(o.x, 0.0))) - ld), abs(log(depthAt(uv - vec2(o.x, 0.0))) - ld)),
    max(abs(log(depthAt(uv + vec2(0.0, o.y))) - ld), abs(log(depthAt(uv - vec2(0.0, o.y))) - ld))
  );
  if (d < 600.0) d *= uScale;  // sky stays put
  vWorld = uPos + dir * d;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}
`;

/** GLSL 3 (two outputs): colour + weight, and (distance from camera, angle weight). */
export const depthMeshFragmentShader = /* glsl */ `
${equirectGlsl}
${equirectSampleGlsl}
${lookGlsl}
${carryGlsl}
uniform sampler2D uPano;
uniform sampler2D uLook;
uniform float uHasLook;
uniform float uLookK;
uniform mat3 uRot;
uniform vec3 uPos;
uniform vec3 uCamPos;  // camera position (viewer world)
uniform float uHasGeo;
uniform vec2 uEdge;  // log-depth jump where the weight starts / finishes dropping
uniform vec3 uGain;  // colour grade, linear light (viewer/colourMatch.ts)
uniform vec3 uOff;
uniform sampler2D uClean;  // the street under the rider (nadir patch), if uHasClean
uniform float uHasClean;
uniform sampler2D uRig;  // camera rig mask, 1 = rig (rig.png)
uniform float uHasRig;
in vec3 vWorld;
in float vEdge;
layout(location = 0) out highp vec4 outColour;
layout(location = 1) out highp vec4 outGeo;

// Angle (radians) at which a pano's weight has halved.
const float ANGLE_HALF = 0.12;

void main() {
  // Direction from the pano centre to this surface point: exact view ray when the camera
  // sits at the centre, whatever the triangle's shape.
  vec3 rel = vWorld - uPos;
  vec3 dir = normalize(rel);
  vec2 uv = equirectUv(uRot, dir);
  vec3 view = normalize(vWorld - uCamPos);
  vec3 n = cross(dFdx(vWorld), dFdy(vWorld));
  n = length(n) > 1e-12 ? normalize(n) : -view;
  if (dot(n, view) > 0.0) n = -n;
  vec3 c = panoColour(uPano, uLook, uHasLook, uLookK, uv, uClean, uHasClean);
  if (uCarryK > 0.0) {
    vec4 carried = carriedLook(vWorld);
    c = mix(c, carried.rgb, uCarryK * carried.a);
  }
  c = weatherFx(c, uPano, uLook, uHasLook, uLookK, uRot, dir, rel, uPos,
                length(vWorld - uCamPos), view, n, uHasGeo);
  c = max(c * uGain + uOff, 0.0);
  float valid = 1.0 - smoothstep(uEdge.x, uEdge.y, vEdge);
  float rig = nadirWeight(uv);
  if (uHasRig > 0.5) rig = max(rig, uNadir * textureLod(uRig, uv, 0.0).r);
  valid *= 1.0 - 0.97 * rig;  // the rig: let the other pano show the street
  float angle = acos(clamp(dot(view, dir), -1.0, 1.0));
  float angleW = 1.0 / (1.0 + (angle / ANGLE_HALF) * (angle / ANGLE_HALF));
  // Alpha = blend weight; never 0, so covered pixels stay distinguishable from empty ones.
  outColour = vec4(c, 0.002 + 0.998 * valid);
  outGeo = vec4(length(vWorld - uCamPos), 0.05 + 0.95 * angleW, 0.0, 1.0);
}
`;

export const compositeVertexShader = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/** Weighted blend of the two rendered panos; inputs are linear, output gets sRGB encoding. */
export const compositeFragmentShader = /* glsl */ `
uniform sampler2D uA;
uniform sampler2D uB;
uniform sampler2D uGeoA;
uniform sampler2D uGeoB;
uniform float uMix;
uniform float uSoftZ;  // 1 = soft depth test + angle weights, 0 = the plain blend
varying vec2 vUv;

void main() {
  vec4 a = texture2D(uA, vUv);
  vec4 b = texture2D(uB, vUv);
  float wa = (1.0 - uMix) * a.a;
  float wb = uMix * b.a;
  if (uSoftZ > 0.5) {
    vec2 ga = texture2D(uGeoA, vUv).xy;
    vec2 gb = texture2D(uGeoB, vUv).xy;
    wa *= ga.y;
    wb *= gb.y;
    // A surface well behind the other pano's solid (non-edge) surface is hidden by it.
    float hideB = smoothstep(1.06, 1.25, gb.x / max(ga.x, 1e-3)) * smoothstep(0.3, 0.8, a.a);
    float hideA = smoothstep(1.06, 1.25, ga.x / max(gb.x, 1e-3)) * smoothstep(0.3, 0.8, b.a);
    wa *= 1.0 - 0.97 * hideA;
    wb *= 1.0 - 0.97 * hideB;
  }
  float s = wa + wb;
  vec3 c = s > 1e-6 ? (wa * a.rgb + wb * b.rgb) / s : (a.a >= b.a ? a.rgb : b.rgb);
  gl_FragColor = vec4(c, 1.0);
  #include <colorspace_fragment>
}
`;

/** Log-depth jump (natural log) over 1.5 texels where a fragment counts as a depth edge. */
export const DEPTH_EDGE: [number, number] = [0.25, 0.6];
