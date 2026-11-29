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
}

export const NO_EFFECTS: LookEffects = { fog: 0, fogTint: [1, 1, 1], wet: 0, particles: null };

const PRESET_EFFECTS: Record<string, Partial<LookEffects>> = {
  snow: { fog: 0.009, fogTint: [1.02, 1.03, 1.06], particles: 'snow' },
  'rainy-night': { fog: 0.014, fogTint: [0.9, 0.95, 1.05], wet: 1, particles: 'rain' },
  autumn: { fog: 0.0035, fogTint: [1.05, 1.0, 0.92] },
  'film-noir': { fog: 0.012, wet: 0.6 },
  cyberpunk: { fog: 0.016, fogTint: [1.0, 0.9, 1.1], wet: 0.8, particles: 'rain' },
};

/** Effects for what the user picked (none for the plain photo). */
export function effectsFor(v: Vibe): LookEffects {
  const fx: LookEffects = { ...NO_EFFECTS, ...(PRESET_EFFECTS[v.preset ?? ''] ?? {}) };
  const words = v.prompt.toLowerCase();
  if (!words) return fx;
  if (/\b(snow|snowy|snowing|blizzard|winter)\b/.test(words)) {
    fx.particles = 'snow';
    fx.fog = Math.max(fx.fog, 0.008);
  }
  if (/\b(rain|rainy|raining|storm|stormy|downpour|drizzle)\b/.test(words)) {
    fx.particles = fx.particles ?? 'rain';
    fx.wet = Math.max(fx.wet, 1);
    fx.fog = Math.max(fx.fog, 0.01);
  }
  if (/\b(wet|puddles?)\b/.test(words)) fx.wet = Math.max(fx.wet, 0.8);
  if (/\b(fog|foggy|mist|misty|haze|hazy)\b/.test(words)) fx.fog = Math.max(fx.fog, 0.025);
  return fx;
}

export function hasEffects(fx: LookEffects): boolean {
  return fx.fog > 0 || fx.wet > 0 || fx.particles !== null;
}
