import type { LookInfo, LookParams, LookSun } from '../backend/client';
import type { SunPosition } from '../weather/sun';
import { sunDirection } from '../weather/sun';
import type { Mat3 } from '../viewer/viewMath';

/** Same ids as PRESETS in backend/pipeline/stylize.py (labels shown offline too). */
export const LOOK_PRESETS: readonly { id: string; label: string }[] = [
  { id: 'sunlight', label: 'Sunlight' },
  { id: 'snow', label: 'Snow' },
  { id: 'rainy-night', label: 'Rainy night' },
  { id: 'autumn', label: 'Autumn' },
  { id: 'watercolour', label: 'Watercolour' },
  { id: 'ukiyo-e', label: 'Ukiyo-e' },
  { id: 'pixel-art', label: 'Pixel art' },
  { id: 'film-noir', label: 'Film noir' },
  { id: 'oil-painting', label: 'Oil painting' },
  { id: 'cyberpunk', label: 'Cyberpunk night' },
];

/** Painterly styles: the look is the picture (no photo detail on top), made at the larger size. */
const ARTISTIC_PRESETS = new Set(['watercolour', 'ukiyo-e', 'pixel-art', 'oil-painting']);
const ARTISTIC_WORDS =
  /\b(painting|painted|watercolou?r|oil|woodblock|ukiyo|pixel|sketch|drawing|cartoon|anime|comic|illustration|impressionis\w*|gouache|charcoal)\b/i;

export function isArtistic(v: Pick<Vibe, 'preset' | 'prompt'>): boolean {
  return (!!v.preset && ARTISTIC_PRESETS.has(v.preset)) || ARTISTIC_WORDS.test(v.prompt);
}

/** Photo detail on the look's tones: kept for photographic looks, off for painterly ones. */
export function effectiveDetail(v: Pick<Vibe, 'preset' | 'prompt'>, detail: number): number {
  return isArtistic(v) ? Math.min(detail, 0.08) : detail;
}

/** Weather presets change regions (same rule as stylize.default_scope). */
const WEATHER_PRESETS = new Set(['snow', 'rainy-night', 'autumn']);

export function lookScope(v: Pick<Vibe, 'preset' | 'prompt'>): 'regions' | null {
  return v.preset && WEATHER_PRESETS.has(v.preset) && !v.prompt.trim() ? 'regions' : null;
}

export type LightMode = 'photo' | 'capture' | 'custom';

/** What the user picked; turned into per-pano LookParams (the sun depends on the pano). */
export interface Vibe {
  preset: string | null;
  prompt: string;
  light: LightMode;
  /** World sun for 'custom' (compass bearing, degrees above the horizon). */
  customSun: { bearing: number; altitude: number };
  size: LookParams['size'];
  seed: number;
}

export const DEFAULT_VIBE: Vibe = {
  preset: null,
  prompt: '',
  light: 'photo',
  customSun: { bearing: 200, altitude: 35 },
  size: 'preview',
  seed: 7,
};

export function vibeLabel(v: Vibe): string {
  const preset = LOOK_PRESETS.find((p) => p.id === v.preset)?.label;
  if (preset && v.prompt) return `${preset}: ${v.prompt}`;
  return preset ?? (v.prompt || 'Original');
}

export function hasLook(v: Vibe | null): v is Vibe {
  return !!v && (!!v.preset || !!v.prompt.trim());
}

/**
 * World sun -> the pano's image frame (what the backend expects): through the pano's
 * world→camera rotation, like equirectUvRot. Whole degrees, so cached looks match exactly.
 */
export function sunInImage(sun: SunPosition, m: Mat3): LookSun {
  const d = sunDirection(sun);
  const cx = m[0] * d[0] + m[1] * d[1] + m[2] * d[2];
  const cy = m[3] * d[0] + m[4] * d[1] + m[5] * d[2];
  const cz = m[6] * d[0] + m[7] * d[1] + m[8] * d[2];
  const len = Math.hypot(cx, cy, cz) || 1;
  const az = Math.round((Math.atan2(cx, cz) * 180) / Math.PI);
  const el = Math.round((-Math.asin(Math.max(-1, Math.min(1, cy / len))) * 180) / Math.PI);
  return { azimuth: az === -180 ? 180 : az, elevation: el };
}

export function lookParams(v: Vibe, worldSun: SunPosition | null, rotation: Mat3): LookParams {
  return {
    preset: v.preset,
    prompt: v.prompt.trim(),
    seed: v.seed,
    strength: null,
    sun: worldSun ? sunInImage(worldSun, rotation) : null,
    steps: 25,
    size: v.size,
    scope: lookScope(v),
  };
}

/** Exact match of normalised params (the backend echoes them with the same rounding). */
export function sameParams(a: LookParams, b: LookParams): boolean {
  return (
    (a.preset ?? null) === (b.preset ?? null) &&
    (a.prompt ?? '') === (b.prompt ?? '') &&
    a.seed === b.seed &&
    (a.strength ?? null) === (b.strength ?? null) &&
    a.steps === b.steps &&
    a.size === b.size &&
    (a.scope ?? null) === (b.scope ?? null) &&
    (a.sun === null || b.sun === null
      ? a.sun === b.sun
      : a.sun.azimuth === b.sun.azimuth && a.sun.elevation === b.sun.elevation)
  );
}

export function findLook(looks: readonly LookInfo[], params: LookParams): LookInfo | null {
  return looks.find((l) => sameParams(l.params, params)) ?? null;
}

/**
 * Like findLook, but a weather look made before scopes existed (a full repaint) stands in
 * when the weather version hasn't been made yet; `legacy` says so.
 */
export function findLookOrLegacy(
  looks: readonly LookInfo[],
  params: LookParams,
): { info: LookInfo; legacy: boolean } | null {
  const hit = findLook(looks, params);
  if (hit) return { info: hit, legacy: false };
  if (!params.scope) return null;
  const old = findLook(looks, { ...params, scope: null });
  return old ? { info: old, legacy: true } : null;
}
