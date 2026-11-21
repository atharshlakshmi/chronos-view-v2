/**
 * Equirect sphere shader. Samples by *world* direction through each pano's own rotation
 * (uRotA/uRotB = viewMath.panoRotation), so tilted captures are levelled and two panos
 * (Stage 2 year blending) stay aligned. GLSL mirror of viewMath.equirectUvRot().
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
varying vec3 vDir;

const float PI = 3.141592653589793;

vec4 samplePano(sampler2D tex, mat3 rot, vec3 dir) {
  vec3 c = normalize(rot * dir);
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
  vec4 a = samplePano(uPanoA, uRotA, dir);
  vec4 color = a;
  if (uMix > 0.0) color = mix(a, samplePano(uPanoB, uRotB, dir), uMix);
  gl_FragColor = color;
  #include <colorspace_fragment>
}
`;
