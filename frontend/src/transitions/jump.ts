import { smootherstep, type Transition } from './Transition';

/**
 * Mapillary's cut: the step MapillaryJS (mapillary.com's viewer) takes when it can't move
 * through its reconstruction ("motionless", StateBase/TraversingState on main, read 12-03).
 * The camera jumps to the new pano at once and the two photos, each seen flat from its own
 * centre, dissolve over 16 frames at 60 fps (alpha + 1/40 × 2.5 per frame) eased with
 * three.js smootherstep. The duration ignores the step length; view direction and zoom are
 * kept. (MapillaryJS eases linearly in the middle of a queued run; we ease every step.)
 */
export const JUMP_MS = (16 / 60) * 1000;

export const jumpTransition: Transition = {
  name: 'jump',
  durationMs: () => JUMP_MS,
  frame: (t) => ({ travel: t > 0 ? 1 : 0, mix: smootherstep(t), warp: 'none' }),
};
