/**
 * Stage 3 wiring: weather and sun at the capture time, shown in the panel, with a sun marker
 * in the viewer. Also fixes mislabelled capture times per sequence using the sun in the photo.
 */
import { compassPoint } from '../core/geo';
import type { PanoMetadata, TimeCorrection } from '../core/types';
import type { Activity } from '../ui/activity';
import { weatherIcon } from '../ui/icons';
import type { HistoricalView, WeatherPanel } from '../ui/weatherPanel';
import type { Mat3, Vec3 } from '../viewer/viewMath';
import { hourAt, type KeyValueStore, type OpenMeteoClient, type WeatherSeries } from './openMeteo';
import { sunDay, sunDirection, sunPhase, sunPosition, type SunPosition } from './sun';
import { chooseCorrection, type RgbaImage } from './timeCorrection';
import {
  approxOffsetMinutes,
  formatAtOffset,
  formatClock,
  formatOffset,
  utcOffsetMinutes,
} from './timeZone';
import { describeWeatherCode } from './wmo';

/** Look for the sun only once the user has stood still this long (decoding costs ~20 ms). */
const SUN_CHECK_IDLE_MS = 1500;
/** Panos of one sequence to try before giving up on finding the sun. */
const SUN_CHECK_TRIES = 3;
const PREFS_KEY = 'chronos.wx.prefs';
const MANUAL_PREFIX = 'chronos.timefix.';

export interface WeatherDeps {
  viewer: { setSunMarker(dir: Vec3 | null): void };
  panel: WeatherPanel;
  client: OpenMeteoClient;
  /** Small RGBA copy of a pano (for finding the sun), or null if unavailable. */
  image: (meta: PanoMetadata) => Promise<RgbaImage | null>;
  /** World→camera matrix the viewer uses for this pano (incl. year alignment). */
  rotation: (meta: PanoMetadata) => Mat3;
  /** True while a step is running or queued. */
  busy: () => boolean;
  store: KeyValueStore | null;
  /** Reports background work (weather download, time check) in the UI. */
  activity?: Pick<Activity, 'set' | 'end'>;
}

interface Prefs {
  sunMarker: boolean;
}

type CheckState =
  | { kind: 'manual'; hours: number }
  | { kind: 'stored'; hours: number }
  | { kind: 'sun'; hours: number }
  | { kind: 'unclear'; tries: number }
  | { kind: 'pending'; tries: number };

const DEFAULT_PREFS: Prefs = { sunMarker: true };
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const fmt = (v: number | null, digits: number, unit: string): string =>
  v === null ? '–' : `${v.toFixed(digits)} ${unit}`;

export class WeatherController {
  private prefs: Prefs;
  private meta: PanoMetadata | null = null;
  private series: WeatherSeries | null = null;
  private seriesStatus: 'loading' | 'ready' | 'unavailable' = 'loading';
  private readonly checks = new Map<string, CheckState>();
  private checkTimer: ReturnType<typeof setTimeout> | undefined;
  private generation = 0;

  constructor(private readonly d: WeatherDeps) {
    this.prefs = { ...DEFAULT_PREFS, ...this.readJson<Partial<Prefs>>(PREFS_KEY) };
  }

  // ---------- inputs from the panel ----------

  setSunMarker(on: boolean): void {
    this.prefs.sunMarker = on;
    this.savePrefs();
    this.render();
  }

  /** The user picks how to read the recorded time; remembered for the whole sequence. */
  setTimeChoice(hours: number): void {
    const meta = this.meta;
    if (!meta) return;
    const key = this.sequenceKey(meta);
    this.checks.set(key, { kind: 'manual', hours });
    try {
      this.d.store?.setItem(MANUAL_PREFIX + key, JSON.stringify({ hours }));
    } catch {
      // not remembered across reloads
    }
    this.render();
  }

  // ---------- inputs from the app ----------

  /** A pano is on screen (also called for every walking step). */
  show(meta: PanoMetadata): void {
    const gen = ++this.generation;
    this.meta = meta;
    const key = this.sequenceKey(meta);
    if (!this.checks.has(key)) this.checks.set(key, this.initialCheck(meta));
    const at = this.recordedInstant(meta);
    this.series = null;
    this.seriesStatus = 'loading';
    this.render();
    this.d.activity?.set('weather', 'Loading weather');
    this.d.client
      .series(meta.lat, meta.lng, at)
      .finally(() => {
        if (gen === this.generation) this.d.activity?.end('weather');
      })
      .then((s) => {
        if (gen !== this.generation) return;
        this.series = s;
        this.seriesStatus = hourAt(s, this.trueInstant(meta)) ? 'ready' : 'unavailable';
        this.render();
      })
      .catch(() => {
        if (gen !== this.generation) return;
        this.seriesStatus = 'unavailable';
        this.render();
      });
    this.scheduleSunCheck(gen);
  }

  /** What Export should save into meta.json. */
  correctionFor(meta: PanoMetadata): TimeCorrection | undefined {
    const c = this.checks.get(this.sequenceKey(meta));
    if (c?.kind === 'manual') return { hours: c.hours, method: 'manual' };
    if (c?.kind === 'sun') return { hours: c.hours, method: 'sun' };
    return meta.timeCorrection;
  }

  // ---------- time ----------

  /** The sun at the capture's true instant (corrected time, when known for its sequence). */
  sunFor(meta: PanoMetadata): SunPosition {
    return sunPosition(this.trueInstant(meta), meta.lat, meta.lng);
  }

  private sequenceKey(meta: PanoMetadata): string {
    return meta.sequenceId ?? meta.panoId;
  }

  private initialCheck(meta: PanoMetadata): CheckState {
    const manual = this.readJson<{ hours: number }>(MANUAL_PREFIX + this.sequenceKey(meta));
    if (manual && Number.isFinite(manual.hours)) return { kind: 'manual', hours: manual.hours };
    if (meta.timeCorrection) return { kind: 'stored', hours: meta.timeCorrection.hours };
    return { kind: 'pending', tries: 0 };
  }

  private correctionHours(meta: PanoMetadata): number {
    const c = this.checks.get(this.sequenceKey(meta));
    return c && 'hours' in c ? c.hours : 0;
  }

  private recordedInstant(meta: PanoMetadata): Date {
    return new Date(meta.capturedAt);
  }

  private trueInstant(meta: PanoMetadata): Date {
    return new Date(this.recordedInstant(meta).getTime() + this.correctionHours(meta) * 3_600_000);
  }

  /** Local UTC offset (minutes) at an instant: the real zone once Open-Meteo told us. */
  private offsetAt(meta: PanoMetadata, at: Date): number {
    const tz = this.series?.timeZone;
    if (tz) {
      try {
        return utcOffsetMinutes(tz, at);
      } catch {
        // unknown zone name: fall through
      }
    }
    return approxOffsetMinutes(meta.lng);
  }

  /** The two readings of the recorded time: as UTC, or as local time labelled UTC. */
  private timeOptions(meta: PanoMetadata): { hours: number; label: string }[] {
    const offset = this.offsetAt(meta, this.recordedInstant(meta));
    const opts = [{ hours: 0, label: 'As recorded (UTC)' }];
    if (offset !== 0) {
      const h = -offset / 60;
      opts.push({
        hours: h,
        label: `Recorded as local time (${h > 0 ? '+' : '−'}${Math.abs(h)} h)`,
      });
    }
    return opts;
  }

  private scheduleSunCheck(gen: number): void {
    clearTimeout(this.checkTimer);
    const meta = this.meta;
    if (!meta) return;
    const state = this.checks.get(this.sequenceKey(meta));
    if (state?.kind !== 'pending') return;
    this.checkTimer = setTimeout(() => {
      if (gen !== this.generation) return;
      if (this.d.busy()) return this.scheduleSunCheck(gen);
      void this.runSunCheck(meta, gen);
    }, SUN_CHECK_IDLE_MS);
  }

  private async runSunCheck(meta: PanoMetadata, gen: number): Promise<void> {
    const key = this.sequenceKey(meta);
    const state = this.checks.get(key);
    if (state?.kind !== 'pending') return;
    this.d.activity?.set('timecheck', 'Checking capture time');
    try {
      await this.sunCheck(meta, gen, key, state.tries);
    } finally {
      this.d.activity?.end('timecheck');
    }
  }

  private async sunCheck(
    meta: PanoMetadata,
    gen: number,
    key: string,
    prevTries: number,
  ): Promise<void> {
    // The offset needs the zone, so wait for the weather answer (it fails soft).
    await this.d.client.series(meta.lat, meta.lng, this.recordedInstant(meta)).catch(() => null);
    const img = await this.d.image(meta).catch((): RgbaImage | null => null);
    const tries = prevTries + 1;
    const recorded = this.recordedInstant(meta);
    const choice = img
      ? chooseCorrection(
          img,
          this.d.rotation(meta),
          this.timeOptions(meta).map((o) => ({
            hours: o.hours,
            sunDir: sunDirection(
              sunPosition(new Date(recorded.getTime() + o.hours * 3_600_000), meta.lat, meta.lng),
            ),
          })),
        )
      : null;
    if (this.checks.get(key)?.kind !== 'pending') return; // the user chose meanwhile
    this.checks.set(
      key,
      choice
        ? { kind: 'sun', hours: choice.hours }
        : tries >= SUN_CHECK_TRIES
          ? { kind: 'unclear', tries }
          : { kind: 'pending', tries },
    );
    console.debug('[time]', key, img ? (choice ?? 'undecided') : 'no image');
    if (gen === this.generation) this.render();
  }

  private timeNote(meta: PanoMetadata): string {
    const c = this.checks.get(this.sequenceKey(meta));
    switch (c?.kind) {
      case 'manual':
        return 'Your choice for this sequence.';
      case 'stored':
        return 'Correction saved with this pano.';
      case 'sun':
        return c.hours === 0
          ? 'Sun check: the sun in the photo is where the recorded time puts it.'
          : `Sun check: the camera stored local time as UTC, so the time is corrected by ${String(c.hours).replace('-', '−')} h.`;
      case 'unclear':
        return "Sun check: the photos can't tell (sun hidden or sky too bright); time not verified.";
      default:
        return 'Checking the time against the sun in the photo…';
    }
  }

  // ---------- output ----------

  private render(): void {
    const meta = this.meta;
    if (!meta) return;
    const at = this.trueInstant(meta);
    const offset = this.offsetAt(meta, at);
    const sun = sunPosition(at, meta.lat, meta.lng);
    const hour = this.series ? hourAt(this.series, at) : null;
    this.d.panel.show(this.view(meta, at, offset, sun, hour));
    this.d.viewer.setSunMarker(this.prefs.sunMarker ? sunDirection(sun) : null);
  }

  private view(
    meta: PanoMetadata,
    at: Date,
    offset: number,
    sun: SunPosition,
    hour: ReturnType<typeof hourAt>,
  ): HistoricalView {
    const day = sunDay(at, meta.lat, meta.lng);
    const info = describeWeatherCode(hour?.weatherCode ?? null);
    const summary =
      this.seriesStatus === 'loading'
        ? 'Loading weather…'
        : this.seriesStatus === 'unavailable' || !hour
          ? 'Weather unavailable (offline or no data); sun still shown.'
          : `${info.label}, ${fmt(hour.temperature, 1, '°C')}`;
    const rows: [string, string][] = [
      [
        'Local time',
        `${formatAtOffset(at, offset)} (${formatOffset(offset)}${this.series?.timeZone ? '' : ', approx.'})`,
      ],
      ['Sun', describeSun(sun)],
      ['Sunrise / set', `${formatClock(day.sunrise, offset)} / ${formatClock(day.sunset, offset)}`],
    ];
    if (hour) {
      const precip =
        hour.snowfall && hour.snowfall > 0
          ? `${hour.snowfall.toFixed(1)} cm snow`
          : fmt(hour.precipitation, 1, 'mm');
      rows.push(
        ['Cloud', fmt(hour.cloudCover, 0, '%')],
        ['Precipitation', precip],
        [
          'Wind',
          hour.windSpeed === null
            ? '–'
            : `${hour.windSpeed.toFixed(0)} km/h${hour.windDirection === null ? '' : ` from ${compassPoint(hour.windDirection)}`}`,
        ],
      );
    }
    const local = new Date(at.getTime() + offset * 60_000);
    const date = `${DAYS[local.getUTCDay()]} ${local.getUTCDate()} ${MONTHS[local.getUTCMonth()]} ${local.getUTCFullYear()}`;
    const brief =
      this.seriesStatus === 'loading'
        ? 'loading weather…'
        : hour
          ? `${info.label}, ${hour.temperature === null ? '–' : Math.round(hour.temperature)} °C`
          : 'weather unavailable';
    return {
      status: this.seriesStatus,
      headline: {
        date,
        sub: `${formatClock(at, offset)} · ${brief}`,
        icon: weatherIcon(hour ? info.kind : null, sun.altitude > 0),
      },
      summary,
      rows,
      timeNote: this.timeNote(meta),
      timeOptions: this.timeOptions(meta),
      timeSelected: this.correctionHours(meta),
      sunMarker: this.prefs.sunMarker,
    };
  }

  private savePrefs(): void {
    try {
      this.d.store?.setItem(PREFS_KEY, JSON.stringify(this.prefs));
    } catch {
      // not remembered
    }
  }

  private readJson<T>(key: string): T | null {
    try {
      const s = this.d.store?.getItem(key);
      return s ? (JSON.parse(s) as T) : null;
    } catch {
      return null;
    }
  }
}

function describeSun(s: SunPosition): string {
  const phase = sunPhase(s.altitude);
  const where = `${Math.abs(s.altitude).toFixed(0)}° ${s.altitude >= 0 ? 'up' : 'below horizon'}, ${compassPoint(s.bearing)} (${s.bearing.toFixed(0)}°)`;
  return phase === 'day' ? where : `${where} · ${phase === 'golden' ? 'golden hour' : phase}`;
}
