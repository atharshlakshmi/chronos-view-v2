import { describe, expect, it } from 'vitest';
import { effectsFor, hasEffects } from './effects';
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
    expect(snow.snow).toBe(1);
    expect(rain.snow).toBe(0);
    expect(hasEffects(effectsFor({ ...DEFAULT_VIBE, preset: null }))).toBe(false);
    expect(hasEffects(effectsFor(DEFAULT_VIBE))).toBe(false);
  });

  it('a typed prompt gets effects from its words', () => {
    const fx = effectsFor({ ...DEFAULT_VIBE, prompt: 'a foggy street in the rain' });
    expect(fx.particles).toBe('rain');
    expect(fx.wet).toBe(1);
    expect(fx.fog).toBeGreaterThanOrEqual(0.025);
    expect(hasEffects(effectsFor({ ...DEFAULT_VIBE, prompt: 'a street on Mars' }))).toBe(false);
  });
});
