import { easeInOutSine, type Transition } from './Transition';

/** Teleport (map click, long jump): a short dissolve with no camera motion. */
export const crossfadeTransition: Transition = {
  name: 'crossfade',
  durationMs: () => 380,
  frame: (t) => ({ travel: 0, mix: easeInOutSine(t), warp: 'none' }),
};
