/**
 * Motion blur while walking: a radial blur away from the focus of expansion (the point on
 * screen the camera moves towards), longer the further a pixel is from it and the faster the
 * walk. Seen from the side it turns into a horizontal streak, as a moving eye sees it. It
 * also hides the small mismatches of the depth warp mid-step.
 */
export const postVertexShader = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const postFragmentShader = /* glsl */ `
uniform sampler2D uScene;
uniform vec2 uRes;      // drawing buffer, pixels
uniform vec2 uFoe;      // focus of expansion, pixels (may lie far off screen)
uniform float uAmount;  // blur length per pixel of distance from the focus
uniform float uMaxLen;  // longest blur, pixels
varying vec2 vUv;

void main() {
  vec2 px = vUv * uRes;
  vec2 v = (px - uFoe) * uAmount;
  float l = length(v);
  if (l > uMaxLen) v *= uMaxLen / l;
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    float t = float(i) / 7.0 - 0.5;
    acc += texture2D(uScene, (px + v * t) / uRes).rgb;
  }
  gl_FragColor = vec4(acc / 8.0, 1.0);
  #include <colorspace_fragment>
}
`;

/** Blur strength for a walking speed (m/s): returns [amount, max length in CSS pixels]. */
export function blurFor(speed: number): [number, number] {
  const v = Math.max(0, speed);
  return [0.0055 * v, Math.min(18, 1.5 + 2.6 * v)];
}
