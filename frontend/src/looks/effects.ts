/**
 * Depth-based weather effects that come with a look (11-29): fog by real distance, wet
 * ground with reflections, and falling snow or rain. They are drawn by the viewer over the
 * look (never over the plain photo) and fade with it. Presets have fixed effects; a typed
 * prompt gets falling snow or rain and glow from its words ("snow", "rain", "night").
 */
import type { ParticleKind } from '../viewer/particles';
import { isArtistic, type Vibe } from './params';

export interface LookEffects {
  /** Fog density, 1/m (0.01 ≈ 63% veiled at 100 m). */
  fog: number;
  /** Multiplies the look's horizon colour used as the fog colour. */
  fogTint: [number, number, number];
  /** Wet ground, 0..1. */
  wet: number;
  /** Falling particles. */
  particles: ParticleKind | null;
  /** Glow around the look's bright lights (neon, lamps, lit windows), 0..1. */
  glow: number;
  /**
   * Instant grade (Stage 5c): the preset's mood on the plain photo while the hosted look is
   * made, or instead of it when none can be. Saturation and brightness multipliers, a
   * linear-light tint, and how far the sky (where depth says sky) moves to `skyColour`.
   */
  sat: number;
  bright: number;
  tint: [number, number, number];
  sky: number;
  skyColour: [number, number, number];
}

export const NO_EFFECTS: LookEffects = {
  fog: 0,
  fogTint: [1, 1, 1],
  wet: 0,
  particles: null,
  glow: 0,
  sat: 1,
  bright: 1,
  tint: [1, 1, 1],
  sky: 0,
  skyColour: [0.5, 0.5, 0.5],
};

// Stage 5b: the hosted looks paint their own wet, reflecting streets, so the viewer's wet
// ground is off for them (added on top it speckled the ground).
// Grade values from the teammate's `test` branch (11-29), to be tuned against approved looks.
const PRESET_EFFECTS: Record<string, Partial<LookEffects>> = {
  snow: {
    fog: 0.009,
    fogTint: [1.02, 1.03, 1.06],
    particles: 'snow',
    sat: 0.5,
    bright: 1.12,
    tint: [0.96, 0.99, 1.07],
    sky: 0.9,
    skyColour: [0.6, 0.65, 0.72],
  },
  'rainy-night': {
    fog: 0.01,
    fogTint: [0.9, 0.95, 1.05],
    wet: 0,
    particles: 'rain',
    glow: 0.45,
    sat: 0.55,
    bright: 0.3,
    tint: [0.7, 0.84, 1.2],
    sky: 1,
    skyColour: [0.03, 0.045, 0.08],
  },
  cyberpunk: {
    fog: 0.007,
    fogTint: [1.0, 0.9, 1.1],
    wet: 0,
    particles: 'rain',
    glow: 1,
    sat: 1.3,
    bright: 0.35,
    tint: [1.1, 0.78, 1.28],
    sky: 1,
    skyColour: [0.07, 0.03, 0.13],
  },
  // Back 12-01; grades from the `test` branch (Sunlight, Autumn), Film noir as a dark,
  // colourless night. Painterly presets have none (`isArtistic`).
  sunlight: { sat: 1.12, bright: 1.06, tint: [1.07, 1.02, 0.9] },
  autumn: {
    fog: 0.0035,
    fogTint: [1.05, 1.0, 0.92],
    sat: 1.25,
    tint: [1.1, 1.0, 0.82],
  },
  'film-noir': {
    fog: 0.008,
    fogTint: [1, 1, 1],
    glow: 0.5,
    sat: 0,
    bright: 0.45,
    sky: 1,
    skyColour: [0.05, 0.05, 0.05],
  },
};

/** Effects for what the user picked (none for the plain photo). */
export function effectsFor(v: Vibe): LookEffects {
  // A painting with 3D snow, fog or a photo grade on it reads as a mistake.
  if (isArtistic(v)) return { ...NO_EFFECTS };
  const fx: LookEffects = { ...NO_EFFECTS, ...(PRESET_EFFECTS[v.preset ?? ''] ?? {}) };
  const words = v.prompt.toLowerCase();
  if (!words) return fx;
  // Typed looks are hosted and the model paints the air and ground they ask for (fog, wet
  // streets): the viewer adds only what moves or shines.
  if (/\b(snow|snowy|snowing|blizzard|winter)\b/.test(words)) fx.particles = 'snow';
  if (/\b(rain|rainy|raining|storm|stormy|downpour|drizzle)\b/.test(words)) {
    fx.particles = fx.particles ?? 'rain';
  }
  if (/\b(night|midnight)\b/.test(words)) fx.glow = Math.max(fx.glow, 0.45);
  return fx;
}

export function hasEffects(fx: LookEffects): boolean {
  return fx.fog > 0 || fx.wet > 0 || fx.particles !== null || hasGrade(fx);
}

/** True when the preset changes the plain photo's colours (the instant grade). */
export function hasGrade(fx: LookEffects): boolean {
  return fx.sky > 0 || fx.sat !== 1 || fx.bright !== 1 || fx.tint.some((t) => t !== 1);
}
