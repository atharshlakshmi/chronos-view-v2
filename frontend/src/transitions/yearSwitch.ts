import { easeInOutSine, smoothstep, type Transition } from './Transition';

/**
 * Jump to another capture year at the same spot. The other year's pano is usually a few
 * metres away, so the camera glides there (same proxy re-projection as walking) while the
 * years dissolve slowly enough to see the change.
 */
export const yearSwitchTransition: Transition = {
  name: 'year-switch',
  durationMs: (d) => Math.min(1400, Math.max(900, 800 + 40 * d)),
  frame: (t) => ({
    travel: easeInOutSine(t),
    mix: smoothstep(0.15, 0.85, t),
    warp: true,
  }),
};
