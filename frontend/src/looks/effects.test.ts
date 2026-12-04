import { describe, expect, it } from 'vitest';
import { effectsFor, hasEffects, hasGrade, NO_EFFECTS } from './effects';
import { DEFAULT_VIBE } from './params';

describe('look effects', () => {
  it('weather presets come with depth effects, styles and the photo without', () => {
    const snow = effectsFor({ ...DEFAULT_VIBE, preset: 'snow' });
    expect(snow.particles).toBe('snow');
    expect(snow.fog).toBeGreaterThan(0);
    const rain = effectsFor({ ...DEFAULT_VIBE, preset: 'rainy-night' });
    expect(rain.particles).toBe('rain');
    expect(rain.wet).toBe(0); // the hosted look paints its own wet street
    // Cyberpunk: the hosted look paints its own wet street; the viewer adds glow instead.
    const neon = effectsFor({ ...DEFAULT_VIBE, preset: 'cyberpunk' });
    expect(neon.wet).toBe(0);
    expect(neon.glow).toBe(1);
    expect(snow.glow).toBe(0);
    expect(hasEffects(effectsFor({ ...DEFAULT_VIBE, preset: null }))).toBe(false);
    expect(hasEffects(effectsFor(DEFAULT_VIBE))).toBe(false);
  });

  it('a typed prompt gets effects from its words', () => {
    const fx = effectsFor({ ...DEFAULT_VIBE, prompt: 'a foggy street in the rain' });
    expect(fx.particles).toBe('rain');
    // Hosted: the model paints the fog and wet street it was asked for.
    expect(fx.wet).toBe(0);
    expect(fx.fog).toBe(0);
    expect(effectsFor({ ...DEFAULT_VIBE, prompt: 'the street at night' }).glow).toBeGreaterThan(0);
    expect(hasEffects(effectsFor({ ...DEFAULT_VIBE, prompt: 'a street on Mars' }))).toBe(false);
  });

  it('painterly looks get no weather or grade (12-01)', () => {
    expect(hasEffects(effectsFor({ ...DEFAULT_VIBE, preset: 'watercolour' }))).toBe(false);
    expect(hasEffects(effectsFor({ ...DEFAULT_VIBE, prompt: 'a snowy street as an oil painting' }))).toBe(false);
    expect(effectsFor({ ...DEFAULT_VIBE, preset: 'film-noir' }).sat).toBe(0);
    expect(hasGrade(effectsFor({ ...DEFAULT_VIBE, preset: 'autumn' }))).toBe(true);
  });

  it('every preset has an instant grade for the plain photo (Stage 5c), the photo has none', () => {
    const snow = effectsFor({ ...DEFAULT_VIBE, preset: 'snow' });
    expect(hasGrade(snow)).toBe(true);
    expect(snow.sat).toBeLessThan(1); // overcast: less colour
    expect(snow.sky).toBeGreaterThan(0);
    const night = effectsFor({ ...DEFAULT_VIBE, preset: 'rainy-night' });
    expect(night.bright).toBeLessThan(0.5);
    expect(effectsFor({ ...DEFAULT_VIBE, preset: 'cyberpunk' }).sat).toBeGreaterThan(1);
    expect(hasGrade(NO_EFFECTS)).toBe(false);
    expect(hasGrade(effectsFor(DEFAULT_VIBE))).toBe(false);
  });
});
