/**
 * Walking as motion, not as a timed animation: the camera speeds up to a cruising speed,
 * keeps it while a walk key is held (through every pano, so held steps chain seamlessly),
 * and only brakes, to land exactly on the pano, once the key is released.
 */
export interface WalkMotionParams {
  /** Cruising speed, m/s. */
  cruise: number;
  /** m/s². */
  accel: number;
  /** m/s². */
  brake: number;
  /** Never slower than this while moving (so a step always arrives), m/s. */
  minSpeed: number;
}

/** Fast glide (the pre-11-29 default): about cycling speed. */
export const WALK_MOTION: WalkMotionParams = { cruise: 6.5, accel: 18, brake: 16, minSpeed: 0.8 };

export type WalkSpeed = 'walk' | 'brisk' | 'glide';

/**
 * Speeds for ⚙ → Walking speed. "walk" is a person's pace (about 1.4 m/s): it starts and
 * stops over a step or so, like a body would, instead of snapping to speed.
 */
export const WALK_SPEEDS: Record<WalkSpeed, WalkMotionParams> = {
  walk: { cruise: 1.6, accel: 1.6, brake: 2.0, minSpeed: 0.3 },
  brisk: { cruise: 3.2, accel: 4, brake: 4.5, minSpeed: 0.45 },
  glide: WALK_MOTION,
};

export function isWalkSpeed(v: unknown): v is WalkSpeed {
  return v === 'walk' || v === 'brisk' || v === 'glide';
}

export interface WalkState {
  /** Metres travelled along this step. */
  s: number;
  /** Current speed, m/s. */
  v: number;
}

/**
 * Advance by dt seconds towards a step `dist` metres long. With `keepGoing` the camera holds
 * cruising speed through the end of the step; otherwise it brakes so v reaches ~0 at `dist`.
 */
export function advanceWalk(
  state: WalkState,
  dist: number,
  dt: number,
  keepGoing: boolean,
  p: WalkMotionParams = WALK_MOTION,
): WalkState {
  // Brake for where this frame will end, so the speed reaches ~minSpeed right at the pano.
  const remaining = Math.max(0, dist - state.s - state.v * dt);
  let target = keepGoing ? p.cruise : Math.min(p.cruise, Math.sqrt(2 * p.brake * remaining));
  target = Math.max(target, p.minSpeed);
  const v =
    state.v < target
      ? Math.min(target, state.v + p.accel * dt)
      : Math.max(target, state.v - p.brake * dt);
  return { s: Math.min(dist, state.s + ((state.v + v) / 2) * dt), v };
}
