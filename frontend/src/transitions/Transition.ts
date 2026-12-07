/**
 * Pano-to-pano transitions. A transition is a pure function of time, so the viewer stays
 * free of special cases: add a new one by implementing this interface and listing it in
 * registry.ts.
 */

/**
 * How panos are re-projected while the camera is between them:
 *  - none:  plain directional sampling (only valid with travel 0 or 1)
 *  - proxy: stand-in scene (ground plane + facade cylinder), no depth needed
 *  - depth: displaced meshes from real depth; the viewer uses proxy if a pano has no depth
 */
export type WarpMode = 'none' | 'proxy' | 'depth';

export interface TransitionFrame {
  /** Blend from pano A (0) to pano B (1). */
  mix: number;
  /** Fraction of the A→B offset the camera has travelled (0..1). */
  travel: number;
  /** Re-projection to use (anything but 'none' whenever travel is not 0 or 1). */
  warp: WarpMode;
}

export interface Transition {
  readonly name: string;
  durationMs(distanceM: number): number;
  /** Must return mix 0 / travel 0 at t = 0 and mix 1 / travel ∈ {0,1} at t = 1. */
  frame(t: number): TransitionFrame;
  /**
   * Walks only: blend for a travel fraction. When present, the viewer moves the camera at a
   * walking speed instead of on a timed curve (see walkMotion.ts), so held steps chain at a
   * constant speed with no stop at each pano.
   */
  mixAt?(travel: number): number;
}

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** three.js MathUtils.smootherstep on [0, 1] (Ken Perlin's 6t⁵ − 15t⁴ + 10t³). */
export function smootherstep(x: number): number {
  const t = Math.min(1, Math.max(0, x));
  return t * t * t * (t * (t * 6 - 15) + 10);
}

export function easeInOutSine(t: number): number {
  return (1 - Math.cos(Math.PI * Math.min(1, Math.max(0, t)))) / 2;
}
