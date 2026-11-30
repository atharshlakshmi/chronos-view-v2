/**
 * Depth-based weather effects that come with a look (11-29): fog by real distance, wet
 * ground with reflections, and falling snow or rain. They are drawn by the viewer over the
 * look (never over the plain photo) and fade with it. Presets have fixed effects; a typed
 * prompt gets them from its words ("rain", "snow", "fog", "night").
 */
import type { ParticleKind } from '../viewer/particles';
import type { Vibe } from './params';

export interface LookEffects {
  /** Fog density, 1/m (0.01 ≈ 63% veiled at 100 m). */
  fog: number;
  /** Multiplies the look's horizon colour used as the fog colour. */
  fogTint: [number, number, number];
  /** Wet ground, 0..1. */
  wet: number;
  /** Falling particles. */
  particles: ParticleKind | null;
  /**
   * Instant shader grade on the plain photo (shows while the ML look is still being made, or
   * with none): saturation and brightness multipliers, a linear-light tint, and how far the sky
   * (where depth says "sky") is replaced by `skyColour`.
   */
  sat: number;
  bright: number;
  tint: [number, number, number];
  sky: number;
  skyColour: [number, number, number];
  /** Snow lying on the ground and flat surfaces, 0..1. */
  snow: number;
}

export const NO_EFFECTS: LookEffects = {
  fog: 0,
  fogTint: [1, 1, 1],
  wet: 0,
  particles: null,
  sat: 1,
  bright: 1,
  tint: [1, 1, 1],
  sky: 0,
  skyColour: [0.5, 0.5, 0.5],
  snow: 0,
};

const PRESET_EFFECTS: Record<string, Partial<LookEffects>> = {
  sunlight: { sat: 1.12, bright: 1.06, tint: [1.07, 1.02, 0.9] },
  snow: {
    fog: 0.006, fogTint: [1.02, 1.03, 1.06], particles: 'snow',
    sat: 0.5, bright: 1.12, tint: [0.96, 0.99, 1.07], sky: 0.9, skyColour: [0.6, 0.65, 0.72], snow: 0.75,
  },
  'rainy-night': {
    fog: 0.014, fogTint: [0.9, 0.95, 1.05], wet: 1, particles: 'rain',
    sat: 0.55, bright: 0.3, tint: [0.7, 0.84, 1.2], sky: 1, skyColour: [0.03, 0.045, 0.08],
  },
  autumn: { fog: 0.0035, fogTint: [1.05, 1.0, 0.92], sat: 1.25, bright: 1.0, tint: [1.1, 1.0, 0.82] },
  'film-noir': { fog: 0.012, wet: 0.6, sat: 0, bright: 0.85, sky: 0.5, skyColour: [0.3, 0.3, 0.3] },
  cyberpunk: {
    fog: 0.016, fogTint: [1.0, 0.9, 1.1], wet: 0.8, particles: 'rain',
    sat: 1.3, bright: 0.35, tint: [1.1, 0.78, 1.28], sky: 1, skyColour: [0.07, 0.03, 0.13],
  },
};

/** Effects for what the user picked (none for the plain photo). */
export function effectsFor(v: Vibe): LookEffects {
  const fx: LookEffects = { ...NO_EFFECTS, ...(PRESET_EFFECTS[v.preset ?? ''] ?? {}) };
  const words = v.prompt.toLowerCase();
  if (!words) return fx;
  if (/\b(snow|snowy|snowing|blizzard|winter)\b/.test(words)) {
    fx.particles = 'snow';
    fx.fog = Math.max(fx.fog, 0.008);
    fx.sat = Math.min(fx.sat, 0.55);
    fx.bright = Math.max(fx.bright, 1.1);
    fx.sky = Math.max(fx.sky, 0.9);
    fx.skyColour = [0.6, 0.65, 0.72];
    fx.snow = Math.max(fx.snow, 0.6);
  }
  if (/\b(rain|rainy|raining|storm|stormy|downpour|drizzle)\b/.test(words)) {
    fx.particles = fx.particles ?? 'rain';
    fx.wet = Math.max(fx.wet, 1);
    fx.fog = Math.max(fx.fog, 0.01);
    fx.sat = Math.min(fx.sat, 0.65);
    fx.bright = Math.min(fx.bright, 0.72);
    fx.tint = [0.85, 0.93, 1.08];
    fx.sky = Math.max(fx.sky, 0.9);
    fx.skyColour = [0.2, 0.23, 0.28];
  }
  if (/\b(wet|puddles?)\b/.test(words)) fx.wet = Math.max(fx.wet, 0.8);
  if (/\b(fog|foggy|mist|misty|haze|hazy)\b/.test(words)) {
    fx.fog = Math.max(fx.fog, 0.025);
    fx.sat = Math.min(fx.sat, 0.7);
    fx.sky = Math.max(fx.sky, 0.8);
    fx.skyColour = [0.55, 0.58, 0.62];
  }
  if (/\b(night|midnight|dark)\b/.test(words)) {
    fx.bright = Math.min(fx.bright, 0.3);
    fx.tint = [0.75, 0.86, 1.15];
    fx.sky = 1;
    fx.skyColour = [0.03, 0.045, 0.08];
  }
  return fx;
}

export function hasEffects(fx: LookEffects): boolean {
  return (
    fx.fog > 0 ||
    fx.wet > 0 ||
    fx.particles !== null ||
    fx.sky > 0 ||
    fx.snow > 0 ||
    fx.sat !== 1 ||
    fx.bright !== 1 ||
    fx.tint.some((t) => t !== 1)
  );
}
