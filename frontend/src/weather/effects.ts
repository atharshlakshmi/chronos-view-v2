/**
 * Cheap weather and light effects, as plain parameters for the viewer's effects pass
 * (viewer/effectsShader.ts). Historical and Creative each build their own set from their own
 * state, so the two modes never mix values.
 */
import type { Vec3 } from '../viewer/viewMath';
import { sunPhase, type SunPhase } from './sun';
import { describeWeatherCode } from './wmo';

export type Rgb = [number, number, number];

export interface EffectParams {
  /** Fog density, 0 (off) to 1 (about 25 m visibility). Uses depth where available. */
  fog: number;
  fogColor: Rgb;
  /** Particle amounts, 0..1. */
  rain: number;
  snow: number;
  /** Colour grade (applied in linear light). */
  exposure: number;
  saturation: number;
  contrast: number;
  tint: Rgb;
  /** Replace the sky with a gradient (amount 0 = keep the photo's sky). */
  sky: { top: Rgb; horizon: Rgb; amount: number };
  stars: number;
  /** Sun direction in the viewer frame, for the marker and glow. */
  sunDir: Vec3 | null;
  sunMarker: boolean;
  sunGlow: number;
}

export const NEUTRAL: EffectParams = {
  fog: 0,
  fogColor: [0.75, 0.77, 0.8],
  rain: 0,
  snow: 0,
  exposure: 1,
  saturation: 1,
  contrast: 1,
  tint: [1, 1, 1],
  sky: { top: [0, 0, 0], horizon: [0, 0, 0], amount: 0 },
  stars: 0,
  sunDir: null,
  sunMarker: false,
  sunGlow: 0,
};

/** True when the pass would change nothing (the viewer then skips it). */
export function isNeutral(p: EffectParams): boolean {
  return (
    p.fog === 0 &&
    p.rain === 0 &&
    p.snow === 0 &&
    p.exposure === 1 &&
    p.saturation === 1 &&
    p.contrast === 1 &&
    p.tint.every((t) => t === 1) &&
    p.sky.amount === 0 &&
    p.stars === 0 &&
    !(p.sunDir && (p.sunMarker || p.sunGlow > 0))
  );
}

export type CreativeWeather = 'clear' | 'rain' | 'fog' | 'snow';
/** 'auto' follows the sun at the chosen time; the others force a look. */
export type CreativeLook = 'auto' | SunPhase;

type Grade = Pick<
  EffectParams,
  'exposure' | 'saturation' | 'contrast' | 'tint' | 'sky' | 'stars' | 'sunGlow'
>;

const LOOKS: Record<SunPhase, Grade> = {
  day: {
    exposure: 1,
    saturation: 1,
    contrast: 1,
    tint: [1, 1, 1],
    sky: { top: [0, 0, 0], horizon: [0, 0, 0], amount: 0 },
    stars: 0,
    sunGlow: 0,
  },
  golden: {
    exposure: 1.02,
    saturation: 1.15,
    contrast: 1.08,
    tint: [1.14, 0.97, 0.78],
    sky: { top: [0.32, 0.42, 0.68], horizon: [1.0, 0.58, 0.26], amount: 0.6 },
    stars: 0,
    sunGlow: 0.9,
  },
  twilight: {
    exposure: 0.5,
    saturation: 0.8,
    contrast: 1.05,
    tint: [0.82, 0.84, 1.08],
    sky: { top: [0.08, 0.11, 0.3], horizon: [0.8, 0.42, 0.42], amount: 0.85 },
    stars: 0.3,
    sunGlow: 0.3,
  },
  night: {
    exposure: 0.2,
    saturation: 0.55,
    contrast: 1.1,
    tint: [0.72, 0.82, 1.12],
    sky: { top: [0.006, 0.01, 0.03], horizon: [0.04, 0.05, 0.09], amount: 0.97 },
    stars: 1,
    sunGlow: 0,
  },
};

const OVERCAST_SKY = { top: [0.42, 0.45, 0.5] as Rgb, horizon: [0.6, 0.62, 0.65] as Rgb };

interface WeatherLook {
  fog: number;
  fogColor: Rgb;
  rain: number;
  snow: number;
  exposure: number;
  saturation: number;
  overcast: number;
  tint: Rgb;
}

function weatherLook(kind: CreativeWeather, intensity = 1): WeatherLook {
  const base: WeatherLook = {
    fog: 0,
    fogColor: NEUTRAL.fogColor,
    rain: 0,
    snow: 0,
    exposure: 1,
    saturation: 1,
    overcast: 0,
    tint: [1, 1, 1],
  };
  const k = intensity;
  switch (kind) {
    case 'clear':
      return base;
    case 'rain':
      return {
        ...base,
        rain: 0.85 * k,
        fog: 0.25 * k,
        fogColor: [0.55, 0.58, 0.62],
        exposure: 1 - 0.25 * k,
        saturation: 1 - 0.3 * k,
        overcast: 0.75 * k,
      };
    case 'fog':
      return {
        ...base,
        fog: 0.85 * k,
        fogColor: [0.78, 0.8, 0.82],
        saturation: 1 - 0.2 * k,
        overcast: 0.5 * k,
      };
    case 'snow':
      return {
        ...base,
        snow: 0.85 * k,
        fog: 0.35 * k,
        fogColor: [0.86, 0.89, 0.93],
        exposure: 1 + 0.05 * k,
        saturation: 1 - 0.25 * k,
        overcast: 0.7 * k,
        tint: [0.95, 0.98, 1.05],
      };
  }
}

function mulRgb(a: Rgb, b: Rgb): Rgb {
  return [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
}

function combine(
  look: Grade,
  wx: WeatherLook,
  sunDir: Vec3 | null,
  sunMarker: boolean,
): EffectParams {
  const exposure = look.exposure * wx.exposure;
  const sky =
    look.sky.amount > 0
      ? {
          top: mulRgb(look.sky.top, [
            1 - 0.4 * wx.overcast,
            1 - 0.4 * wx.overcast,
            1 - 0.4 * wx.overcast,
          ]),
          horizon: look.sky.horizon,
          amount: look.sky.amount,
        }
      : { ...OVERCAST_SKY, amount: wx.overcast };
  return {
    fog: wx.fog,
    // Fog is lit by the same light as everything else.
    fogColor: mulRgb(wx.fogColor, mulRgb(look.tint, [look.exposure, look.exposure, look.exposure])),
    rain: wx.rain,
    snow: wx.snow,
    exposure,
    saturation: look.saturation * wx.saturation,
    contrast: look.contrast,
    tint: mulRgb(look.tint, wx.tint),
    sky,
    stars: look.stars * (1 - Math.min(1, wx.overcast * 1.5)),
    sunDir,
    sunMarker,
    sunGlow: look.sunGlow * (1 - wx.overcast),
  };
}

export interface CreativeInput {
  weather: CreativeWeather;
  look: CreativeLook;
  /** Sun altitude (degrees) at the chosen time of day, for the 'auto' look. */
  sunAltitude: number;
  sunDir: Vec3 | null;
  sunMarker: boolean;
}

/** What-if: the chosen weather and light, regardless of what the data says. */
export function creativeEffects(c: CreativeInput): EffectParams {
  const phase = c.look === 'auto' ? sunPhase(c.sunAltitude) : c.look;
  return combine(LOOKS[phase], weatherLook(c.weather), c.sunDir, c.sunMarker);
}

export interface HistoricalInput {
  weatherCode: number | null;
  cloudCover: number | null;
  sunAltitude: number;
  sunDir: Vec3 | null;
  weatherEffects: boolean;
  sunMarker: boolean;
}

/**
 * What was: the photo already shows the real light, so there is no grade. Precipitation and
 * fog come from the weather code (lighter than Creative: the photo usually shows some of it),
 * and a low sun in a clear sky adds a glow.
 */
export function historicalEffects(h: HistoricalInput): EffectParams {
  const out: EffectParams = { ...NEUTRAL, sunDir: h.sunDir, sunMarker: h.sunMarker };
  if (!h.weatherEffects) return out;
  const info = describeWeatherCode(h.weatherCode);
  const k = 0.6 * info.intensity;
  if (info.kind === 'rain' || info.kind === 'drizzle' || info.kind === 'storm') out.rain = k;
  if (info.kind === 'snow') out.snow = k;
  if (info.kind === 'fog') {
    out.fog = k;
    out.fogColor = [0.78, 0.8, 0.82];
  }
  const phase = sunPhase(h.sunAltitude);
  if (phase === 'golden' && (h.cloudCover ?? 100) < 50) out.sunGlow = 0.5;
  return out;
}
