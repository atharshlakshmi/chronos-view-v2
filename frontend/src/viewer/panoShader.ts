/**
 * Equirect sphere shader. Samples by *world* direction through each pano's own rotation
 * (uRotA/uRotB = viewMath.panoRotation), so tilted captures are levelled and two panos stay
 * aligned. GLSL mirror of viewMath.equirectUvRot() and viewMath.proxyDirection().
 *
 * Walking: the camera sits at uCam (metres, viewer world frame) while panos A and B sit at
 * uPosA/uPosB. With uWarp on, each pano is re-projected via the proxy scene (ground plane +
 * facade cylinder), giving ground parallax as the camera moves; Stage 4 swaps in real depth.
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

export const panoFragmentShader = /* glsl */ `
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
varying vec3 vDir;

const float PI = 3.141592653589793;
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
  vec3 c = normalize(rot * d);
  float lon = atan(c.x, c.z);
  float lat = -asin(clamp(c.y, -1.0, 1.0));
  float u = fract(lon / (2.0 * PI) + 0.5);
  vec2 uv = vec2(u, 0.5 - lat / PI);
  vec2 uvSeam = vec2(fract(u + 0.5), uv.y);     // continuous where u wraps
  vec2 dx = dFdx(uv), dy = dFdy(uv);
  vec2 dxs = dFdx(uvSeam), dys = dFdy(uvSeam);
  if (abs(dxs.x) < abs(dx.x)) dx.x = dxs.x;
  if (abs(dys.x) < abs(dy.x)) dy.x = dys.x;
  return textureGrad(tex, uv, dx, dy);
}

void main() {
  vec3 dir = normalize(vDir);
  vec4 a = samplePano(uPanoA, uRotA, uPosA, dir);
  vec4 color = a;
  // Both branches are uniform, so the derivatives inside samplePano stay well defined.
  if (uSplit >= 0.0) {
    vec4 b = samplePano(uPanoB, uRotB, uPosB, dir);
    color = gl_FragCoord.x / uResolution.x < uSplit ? a : b;
  } else if (uMix > 0.0) {
    color = mix(a, samplePano(uPanoB, uRotB, uPosB, dir), uMix);
  }
  gl_FragColor = color;
  #include <colorspace_fragment>
}
`;
