/**
 * Equirect sphere shader. Samples by *world* direction through each pano's own rotation
 * (uRotA/uRotB = viewMath.panoRotation), so tilted captures are levelled and two panos stay
 * aligned. GLSL mirror of viewMath.equirectUvRot() and viewMath.proxyDirection().
 *
 * Walking: the camera sits at uCam (metres, viewer world frame) while panos A and B sit at
 * uPosA/uPosB. With uWarp on, each pano is re-projected via the proxy scene (ground plane +
 * facade cylinder), giving ground parallax as the camera moves. With real depth the viewer
 * uses the displaced meshes in depthShader.ts instead.
 *
 * three.js compiles ShaderMaterial as GLSL ES 3.00, so textureGrad is available. We pass
 * gradients from a seam-free copy of u to avoid the 1-px mip-level seam where u wraps.
 */
export const panoVertexShader = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/**
 * Shared GLSL: equirect texture coordinates for a viewer-world direction through a pano's
 * rotation (mirror of viewMath.equirectUvRot). Safe in vertex shaders.
 */
export const equirectGlsl = /* glsl */ `
const float PI = 3.141592653589793;

vec2 equirectUv(mat3 rot, vec3 dir) {
  vec3 c = normalize(rot * dir);
  float lon = atan(c.x, c.z);
  float lat = -asin(clamp(c.y, -1.0, 1.0));
  return vec2(fract(lon / (2.0 * PI) + 0.5), 0.5 - lat / PI);
}
`;

/** Fragment-only (uses derivatives): seam-free equirect lookup and the depth debug colours. */
export const equirectSampleGlsl = /* glsl */ `
vec4 sampleEquirect(sampler2D tex, vec2 uv) {
  vec2 uvSeam = vec2(fract(uv.x + 0.5), uv.y);  // continuous where u wraps
  vec2 dx = dFdx(uv), dy = dFdy(uv);
  vec2 dxs = dFdx(uvSeam), dys = dFdy(uvSeam);
  if (abs(dxs.x) < abs(dx.x)) dx.x = dxs.x;
  if (abs(dys.x) < abs(dy.x)) dy.x = dys.x;
  return textureGrad(tex, uv, dx, dy);
}

// Debug colouring of metric depth (log scale, 1–80 m; sky dark). Polynomial turbo approximation.
vec3 depthColor(float d) {
  if (d > 600.0) return vec3(0.12, 0.05, 0.2);
  float x = clamp(1.0 - log(max(d, 1.0)) / log(80.0), 0.0, 1.0);
  vec4 kr = vec4(0.13572138, 4.61539260, -42.66032258, 132.13108234);
  vec4 kg = vec4(0.09140261, 2.19418839, 4.84296658, -14.18503333);
  vec4 kb = vec4(0.10667330, 12.64194608, -60.58204836, 110.36276771);
  vec2 kr2 = vec2(-152.94239396, 59.28637943);
  vec2 kg2 = vec2(4.27729857, 2.82956604);
  vec2 kb2 = vec2(-89.90310912, 27.34824973);
  vec4 v4 = vec4(1.0, x, x * x, x * x * x);
  vec2 v2 = v4.zw * v4.z;
  return vec3(dot(v4, kr) + dot(v2, kr2), dot(v4, kg) + dot(v2, kg2), dot(v4, kb) + dot(v2, kb2));
}
`;

export const panoFragmentShader = /* glsl */ `
${equirectGlsl}
${equirectSampleGlsl}
uniform sampler2D uPanoA;
uniform sampler2D uPanoB;
uniform mat3 uRotA; // viewer world -> camera (x right, y down, z forward)
uniform mat3 uRotB;
uniform float uMix;
uniform float uWarp;  // 0 = plain directional sampling, 1 = proxy re-projection
uniform vec3 uCam;    // camera position
uniform vec3 uPosA;   // pano centres
uniform vec3 uPosB;
uniform vec3 uProxy;  // (cameraHeight, radius, capHeight)
uniform float uSplit; // wipe: A left of this screen fraction, B right; < 0 = off (blend by uMix)
uniform vec2 uResolution;
uniform sampler2D uDepthA;  // Stage 4 depth of pano A (debug view only here)
uniform float uHasDepthA;
uniform sampler2D uDepthB;
uniform float uHasDepthB;
uniform float uReproject;   // compare: show B as seen from A's position, via A's depth
uniform float uDepthScale;  // compare: per-pair multiplier on A's depth (see core/align.ts)
uniform float uDebugDepth;  // 1 = show depth instead of colour (dimmed colour if none yet)
uniform vec3 uGainA;  // colour grade per pano, linear light (viewer/colourMatch.ts)
uniform vec3 uOffA;
uniform vec3 uGainB;
uniform vec3 uOffB;
varying vec3 vDir;

const float INF = 1e9;

vec3 proxyDir(vec3 ro, vec3 rd, vec3 p) {
  vec3 o = ro - p;
  float t = INF;
  if (rd.y < -1e-6) {
    float tg = (-uProxy.x - o.y) / rd.y;
    if (tg > 0.0) t = tg;
  }
  float a = dot(rd.xz, rd.xz);
  if (a > 1e-9) {
    float b = dot(o.xz, rd.xz);
    float c = dot(o.xz, o.xz) - uProxy.y * uProxy.y;
    float disc = b * b - a * c;
    if (disc >= 0.0) {
      float tc = (-b + sqrt(disc)) / a;
      if (tc > 0.0 && tc < t) t = (o.y + tc * rd.y <= uProxy.z) ? tc : INF;
    }
  }
  return t >= INF ? rd : o + t * rd;
}

vec4 samplePano(sampler2D tex, mat3 rot, vec3 pos, vec3 dir) {
  vec3 d = uWarp > 0.5 ? proxyDir(uCam, dir, pos) : dir;
  return sampleEquirect(tex, equirectUv(rot, d));
}

/**
 * Compare (Stage 2 + depth): the other year's pano B was taken uPosB metres away. Each view
 * ray hits the scene at A's depth; sampling B towards that 3D point shows what B saw *from
 * here*, so near objects line up instead of ghosting. Where B's own depth says the point
 * was hidden from B (it saw something nearer), fall back to B's plain image.
 */
vec4 sampleCompareB(vec3 dir) {
  vec4 plain = sampleEquirect(uPanoB, equirectUv(uRotB, dir));
  if (uReproject < 0.5) return plain;
  float dA = texture(uDepthA, equirectUv(uRotA, dir)).r;
  if (dA < 600.0) dA *= uDepthScale;  // sky stays far
  vec3 toPoint = dir * dA - uPosB;
  vec2 uvB = equirectUv(uRotB, toPoint);
  vec4 projected = sampleEquirect(uPanoB, uvB);
  float seen = 1.0;
  if (uHasDepthB > 0.5) {
    float dB = texture(uDepthB, uvB).r;
    seen = 1.0 - smoothstep(1.15, 1.4, length(toPoint) / max(dB, 0.3));
  }
  return mix(plain, projected, seen);
}

void main() {
  vec3 dir = normalize(vDir);
  vec4 a = samplePano(uPanoA, uRotA, uPosA, dir);
  a.rgb = max(a.rgb * uGainA + uOffA, 0.0);
  vec4 color = a;
  // All branches are uniform, so the derivatives inside the samplers stay well defined.
  if (uSplit >= 0.0) {
    vec4 b = uReproject > 0.5 ? sampleCompareB(dir) : samplePano(uPanoB, uRotB, uPosB, dir);
    b.rgb = max(b.rgb * uGainB + uOffB, 0.0);
    color = gl_FragCoord.x / uResolution.x < uSplit ? a : b;
  } else if (uReproject > 0.5) {
    vec4 b = sampleCompareB(dir);
    b.rgb = max(b.rgb * uGainB + uOffB, 0.0);
    color = mix(a, b, uMix);
  } else if (uMix > 0.0) {
    vec4 b = samplePano(uPanoB, uRotB, uPosB, dir);
    b.rgb = max(b.rgb * uGainB + uOffB, 0.0);
    color = mix(a, b, uMix);
  }
  if (uDebugDepth > 0.5) {
    float d = texture(uDepthA, equirectUv(uRotA, dir)).r;
    color = vec4(uHasDepthA > 0.5 ? mix(depthColor(d), color.rgb, 0.15) : color.rgb * 0.3, 1.0);
  }
  gl_FragColor = color;
  #include <colorspace_fragment>
}
`;
