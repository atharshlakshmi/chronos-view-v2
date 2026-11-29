import { easeInOutSine, smoothstep, type Transition } from './Transition';

/**
 * Walk to a neighbouring pano without depth: the camera moves the real SfM distance while both panos are
 * re-projected onto the proxy scene, so the ground streams past with parallax. The blend sits
 * in the middle of the move, where both re-projections are equally (in)accurate.
 */
export const proxyWalkTransition: Transition = {
  name: 'walk',
  durationMs: (d) => Math.min(1100, Math.max(550, 420 + 70 * d)),
  frame: (t) => ({
    travel: easeInOutSine(t),
    mix: smoothstep(0.25, 0.8, t),
    warp: 'proxy',
  }),
  mixAt: (travel) => smoothstep(0.25, 0.8, travel),
};
