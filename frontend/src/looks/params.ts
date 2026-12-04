import type { LookInfo, LookParams, LookPlace, LookSun } from '../backend/client';
import type { PanoMetadata } from '../core/types';
import type { SunPosition } from '../weather/sun';
import { sunDirection } from '../weather/sun';
import type { Mat3 } from '../viewer/viewMath';

/**
 * Same ids as PRESETS in backend/pipeline/stylize.py (labels shown offline too), all made by
 * the hosted model. Stage 5b (11-29) cut the list to three; the rest came back on 12-01.
 */
export const LOOK_PRESETS: readonly { id: string; label: string }[] = [
  { id: 'snow', label: 'Snow' },
  { id: 'rainy-night', label: 'Rainy night' },
  { id: 'cyberpunk', label: 'Cyberpunk night' },
  { id: 'sunlight', label: 'Sunlight' },
  { id: 'autumn', label: 'Autumn' },
  { id: 'film-noir', label: 'Film noir' },
  { id: 'watercolour', label: 'Watercolour' },
  { id: 'oil-painting', label: 'Oil painting' },
  { id: 'ukiyo-e', label: 'Ukiyo-e' },
  { id: 'pixel-art', label: 'Pixel art' },
];

/** Longest typed description (backend stylize.MAX_PROMPT). */
export const MAX_PROMPT = 300;

/** Who makes new looks (backend LookParams.engine). */
export const LOOK_ENGINE = 'hosted' as const;

export function isPreset(id: string | null | undefined): boolean {
  return LOOK_PRESETS.some((p) => p.id === id);
}

/** Weather presets change regions (same rule as stylize.default_scope). */
const WEATHER_PRESETS = new Set(['snow', 'rainy-night', 'autumn']);

/**
 * Painterly looks (idea from the teammate's `test` branch): the painting is the picture, so
 * the photo's detail is never laid back over it and no weather is drawn on it.
 */
const ARTISTIC_PRESETS = new Set(['watercolour', 'oil-painting', 'ukiyo-e', 'pixel-art']);
const ARTISTIC_WORDS =
  /\b(painting|painted|watercolou?r|woodblock|ukiyo|pixel|sketch|drawing|cartoon|anime|comic|illustration|impressionis\w*|gouache|charcoal)\b/i;

export function isArtistic(v: Pick<Vibe, 'preset' | 'prompt'>): boolean {
  return v.preset ? ARTISTIC_PRESETS.has(v.preset) : ARTISTIC_WORDS.test(v.prompt);
}

/** The Photo detail actually used: the slider's, or none for a painterly look. */
export function effectiveDetail(v: Pick<Vibe, 'preset' | 'prompt'>, detail: number): number {
  return isArtistic(v) ? 0 : detail;
}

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
  // A typed look is named by its words, shortened for the status line.
  const typed = v.prompt.length > 40 ? `“${v.prompt.slice(0, 38).trimEnd()}…”` : `“${v.prompt}”`;
  if (preset) return preset;
  return v.prompt ? typed : 'Original';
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
 * Params for a look. Hosted looks (Stage 5b) take a preset or a typed prompt (back 12-01;
 * a preset wins) and the seed: no light or quality, so those are fixed here whatever an
 * older saved vibe says.
 */
export function lookParams(v: Vibe, worldSun: SunPosition | null, rotation: Mat3): LookParams {
  void worldSun;
  void rotation;
  return {
    preset: v.preset,
    prompt: v.preset ? '' : v.prompt.trim().slice(0, MAX_PROMPT),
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

/**
 * Which look stands for a pano when several match (12-01): one the model made for it (on its
 * own or with a neighbour as reference) first, then a tour's, then one borrowed from the
 * neighbours. Newest first within each (the index lists newest first).
 */
export function lookRank(info: LookInfo): number {
  const c = info.params.consistency ?? null;
  return c === null || c === 'neighbour' ? 0 : c === 'borrowed' ? 2 : 1;
}

export function isBorrowed(info: LookInfo): boolean {
  return info.params.consistency === 'borrowed';
}

export function findLook(looks: readonly LookInfo[], params: LookParams): LookInfo | null {
  let best: LookInfo | null = null;
  for (const l of looks) {
    if (sameParams(l.params, params) && (!best || lookRank(l) < lookRank(best))) best = l;
  }
  return best;
}

/** Where a pano sits, for the backend's neighbour looks (api/neighbours.py). */
export function placeOf(meta: PanoMetadata, key?: string): LookPlace {
  return {
    panoId: meta.panoId,
    lat: meta.lat,
    lng: meta.lng,
    heading: meta.heading,
    rotation: meta.pose?.rotation ?? null,
    ...(key ? { key } : {}),
  };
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
