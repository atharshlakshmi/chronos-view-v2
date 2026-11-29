/**
 * The small movements of a walking head: a vertical bob once per footstep, a sideways sway
 * once per stride (two steps) and a slight roll with it. Driven by distance walked, so the
 * rhythm follows the speed, and faded in and out with an envelope so starting and stopping
 * are gentle. Everything is zero at rest, so a pano is still seen from its exact centre.
 */
import type { Vec3 } from './viewMath';

export interface BodyMotionParams {
  /** Metres walked per footstep. */
  stepLength: number;
  /** Vertical bob amplitude at full envelope, metres. */
  bob: number;
  /** Sideways sway amplitude, metres. */
  sway: number;
  /** Roll amplitude, degrees. */
  roll: number;
  /** Speed (m/s) at which the envelope is full. */
  fullSpeed: number;
  /** Envelope time constant, seconds. */
  tau: number;
}

export const BODY_MOTION: BodyMotionParams = {
  stepLength: 0.72,
  bob: 0.022,
  sway: 0.012,
  roll: 0.22,
  fullSpeed: 1.4,
  tau: 0.35,
};

export interface BodyState {
  /** Footsteps taken (fractional). */
  phase: number;
  /** 0..1: how much of the motion is applied. */
  envelope: number;
}

export const BODY_REST: BodyState = { phase: 0, envelope: 0 };

/** Advance by dt seconds at speed v (m/s). */
export function advanceBody(
  s: BodyState,
  v: number,
  dt: number,
  p: BodyMotionParams = BODY_MOTION,
): BodyState {
  // Faster than a walk the body motion stays at its walking size (it is a cue, not a jog).
  const target = Math.min(1, Math.max(0, v) / p.fullSpeed);
  const k = 1 - Math.exp(-dt / p.tau);
  const envelope = s.envelope + (target - s.envelope) * k;
  return {
    phase: (s.phase + (Math.max(0, v) * dt) / p.stepLength) % 1000,
    envelope: envelope < 1e-4 && target === 0 ? 0 : envelope,
  };
}

export interface BodyOffset {
  /** Camera offset in the viewer world frame, metres. */
  offset: Vec3;
  /** Camera roll, degrees. */
  roll: number;
}

/** Offset for the current state; `dir` is the unit horizontal walking direction. */
export function bodyOffset(
  s: BodyState,
  dir: Vec3,
  p: BodyMotionParams = BODY_MOTION,
): BodyOffset {
  if (s.envelope <= 0) return { offset: [0, 0, 0], roll: 0 };
  const e = s.envelope;
  const step = 2 * Math.PI * s.phase;
  // Lowest at each footfall, highest mid-step; sway and roll swing once per two steps.
  const up = -p.bob * e * Math.cos(step);
  const side = p.sway * e * Math.sin(step / 2);
  // Right of the walking direction (viewer frame: x east, z south, y up): (−dz, 0, dx).
  const rx = -dir[2];
  const rz = dir[0];
  return {
    offset: [rx * side, up + p.bob * e, rz * side],
    roll: p.roll * e * Math.sin(step / 2),
  };
}
