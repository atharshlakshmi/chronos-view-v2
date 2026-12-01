import type { LookInfo, LookParams, LookSun } from '../backend/client';
import type { SunPosition } from '../weather/sun';
import { sunDirection } from '../weather/sun';
import type { Mat3 } from '../viewer/viewMath';

/**
 * Same ids as PRESETS in backend/pipeline/stylize.py (labels shown offline too). Stage 5b
 * (11-29): three presets, made by the hosted model; `detail` is the Photo detail they start
 * with (the hosted look adds snow texture, reflections and neon signs that only exist in the
 * look, so it keeps more of its own detail; Cyberpunk keeps all of it). Snow (12-01) keeps
 * the photo's facades: the viewer keeps the look's own pixels where it added something bright
 * and draws the settled snow itself (effects.ts `snow`).
 */
export const LOOK_PRESETS: readonly { id: string; label: string; detail: number }[] = [
  { id: 'snow', label: 'Snow', detail: 0.9 },
  { id: 'rainy-night', label: 'Rainy night', detail: 0.25 },
  { id: 'cyberpunk', label: 'Cyberpunk night', detail: 0 },
];

/** Who makes new looks (backend LookParams.engine). */
export const LOOK_ENGINE = 'hosted' as const;

export function isPreset(id: string | null | undefined): boolean {
  return LOOK_PRESETS.some((p) => p.id === id);
}

/** Weather presets change regions (same rule as stylize.default_scope). */
const WEATHER_PRESETS = new Set(['snow', 'rainy-night']);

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
  size: 'standard',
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

/**
 * Params for a look. Hosted looks (Stage 5b) take only the preset and seed: no prompt, light
 * or quality, so those are fixed here whatever an older saved vibe says.
 */
export function lookParams(v: Vibe, worldSun: SunPosition | null, rotation: Mat3): LookParams {
  void worldSun;
  void rotation;
  return {
    preset: v.preset,
    prompt: '',
    seed: v.seed,
    strength: null,
    sun: null,
    steps: 25,
    size: 'standard',
    scope: lookScope({ preset: v.preset, prompt: '' }),
    engine: LOOK_ENGINE,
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
    (a.engine ?? null) === (b.engine ?? null) &&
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
