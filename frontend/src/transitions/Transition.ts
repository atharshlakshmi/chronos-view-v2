/**
 * Pano-to-pano transitions. A transition is a pure function of time, so the viewer stays
 * free of special cases: add a new one by implementing this interface (Stage 4 adds a
 * depth-based warp next to these).
 */
export interface TransitionFrame {
  /** Blend from pano A (0) to pano B (1). */
  mix: number;
  /** Fraction of the A→B offset the camera has travelled (0..1). */
  travel: number;
  /** Re-project panos through the proxy scene (needed whenever travel is not 0 or 1). */
  warp: boolean;
}

export interface Transition {
  readonly name: string;
  durationMs(distanceM: number): number;
  /** Must return mix 0 / travel 0 at t = 0 and mix 1 / travel ∈ {0,1} at t = 1. */
  frame(t: number): TransitionFrame;
}

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

export function easeInOutSine(t: number): number {
  return (1 - Math.cos(Math.PI * Math.min(1, Math.max(0, t)))) / 2;
}
