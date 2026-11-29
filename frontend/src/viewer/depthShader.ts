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
 */
import { equirectGlsl, equirectSampleGlsl } from './panoShader';

export const depthMeshVertexShader = /* glsl */ `
${equirectGlsl}
uniform sampler2D uDepth;   // metres, R32F, same layout as the equirect
uniform mat3 uRot;          // viewer world -> pano camera frame
uniform vec3 uPos;          // pano centre (viewer world, metres)
uniform vec2 uTexel;        // 1 / depth size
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
  vWorld = uPos + dir * d;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}
`;

export const depthMeshFragmentShader = /* glsl */ `
${equirectGlsl}
${equirectSampleGlsl}
uniform sampler2D uPano;
uniform mat3 uRot;
uniform vec3 uPos;
uniform vec2 uEdge;  // log-depth jump where the weight starts / finishes dropping
uniform vec3 uGain;  // colour grade, linear light (viewer/colourMatch.ts)
uniform vec3 uOff;
varying vec3 vWorld;
varying float vEdge;

void main() {
  // Direction from the pano centre to this surface point: exact view ray when the camera
  // sits at the centre, whatever the triangle's shape.
  vec3 dir = normalize(vWorld - uPos);
  vec4 c = sampleEquirect(uPano, equirectUv(uRot, dir));
  c.rgb = max(c.rgb * uGain + uOff, 0.0);
  float valid = 1.0 - smoothstep(uEdge.x, uEdge.y, vEdge);
  // Alpha = blend weight; never 0, so covered pixels stay distinguishable from empty ones.
  gl_FragColor = vec4(c.rgb, 0.002 + 0.998 * valid);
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
uniform float uMix;
varying vec2 vUv;

void main() {
  vec4 a = texture2D(uA, vUv);
  vec4 b = texture2D(uB, vUv);
  float wa = (1.0 - uMix) * a.a;
  float wb = uMix * b.a;
  float s = wa + wb;
  vec3 c = s > 1e-6 ? (wa * a.rgb + wb * b.rgb) / s : (a.a >= b.a ? a.rgb : b.rgb);
  gl_FragColor = vec4(c, 1.0);
  #include <colorspace_fragment>
}
`;

/** Log-depth jump (natural log) over 1.5 texels where a fragment counts as a depth edge. */
export const DEPTH_EDGE: [number, number] = [0.25, 0.6];
