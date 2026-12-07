import { bearingDeg, haversineM, type LatLng } from '../core/geo';
import type { PanoMetadata } from '../core/types';
import { WALK_SPEEDS, type WalkMotionParams } from '../transitions/walkMotion';

/**
 * Stage 4c: three demos of the same 20 steps for the presentation, played with one click.
 * Everything they need is stored in data/ (route, depth, rider patches, the Snow tour), so
 * they play without the backend; the photos still come from Mapillary.
 */
export interface DemoSpec {
  id: 'ours' | 'snow' | 'original';
  label: string;
  /** One line under the label in the Tour card. */
  blurb: string;
  title: string;
  walk: 'depth' | 'jump';
  /** A preset shown from the route's shared tour, or null for the photo. */
  look: string | null;
  hideRider: boolean;
  matchColours: boolean;
  motionBlur: boolean;
  /** Looks → Options → Photo detail while it plays (0 = the look as made). */
  detail: number;
}

/**
 * The demo routes (data/routes/<id>.json), 21 panoramas each of one capture run, ~3.1 m apart:
 * one straight street, and (owner 12-07, "lighting across streets") the same run turning off
 * Pohjoisesplanadi, across the Esplanadi and on along Eteläesplanadi.
 */
export const DEMO_ROUTES = [
  { id: 'demo-walk', label: 'Street', title: 'One straight street (Pohjoisesplanadi)' },
  { id: 'demo-corners', label: 'Corner', title: 'Two turns: across the Esplanadi to the next street' },
] as const;
export type DemoRouteId = (typeof DEMO_ROUTES)[number]['id'];
export const DEMO_ROUTE: DemoRouteId = 'demo-walk';

export const DEMOS: readonly DemoSpec[] = [
  {
    id: 'ours',
    label: 'Our walk',
    blurb: 'Depth warp, no rider',
    title: 'Depth warp, the rider removed, colours matched, panoramas preloaded',
    walk: 'depth',
    look: null,
    hideRider: true,
    matchColours: true,
    motionBlur: true,
    detail: 0,
  },
  {
    id: 'snow',
    label: 'Our walk in Snow',
    blurb: 'Snow on every step',
    title: 'The same walk with the Snow look on every stop (one shared look along the route)',
    walk: 'depth',
    look: 'snow',
    hideRider: true,
    matchColours: true,
    motionBlur: true,
    // Owner 12-07: "increase the detail slightly": the cobbles and lines show through the snow.
    detail: 0.2,
  },
  {
    id: 'original',
    label: 'The original',
    blurb: 'Mapillary’s cut',
    title: "What Mapillary does: its cut to the next photo, the rider in view, no look",
    walk: 'jump',
    look: null,
    hideRider: false,
    matchColours: false,
    motionBlur: false,
    detail: 0,
  },
];

/**
 * Demos move at half of Shift's glide (owner, 12-07: "50% slower"): 3.25 m/s, ~1 s for a
 * 3 m step, ~20 s for the route. Starting and braking are halved with it.
 */
const GLIDE = WALK_SPEEDS.glide;
export const DEMO_MOTION: WalkMotionParams = {
  cruise: GLIDE.cruise * 0.5,
  accel: GLIDE.accel * 0.5,
  brake: GLIDE.brake * 0.5,
  minSpeed: GLIDE.minSpeed * 0.5,
};
export const DEMO_SPEED_MPS = DEMO_MOTION.cruise;
/** Stops prepared ahead of the one being walked to (depth, rider patch, look, photo). */
const PREPARE_AHEAD = 5;

/** What a demo changes, so the owner's own settings come back afterwards. */
export interface DemoSettings {
  walk: string;
  hideRider: boolean;
  matchColours: boolean;
  motionBlur: boolean;
  look: string | null;
  detail: number;
}

export interface DemoStop extends LatLng {
  panoId: string;
}

export interface DemoState {
  playing: DemoSpec['id'] | null;
  route: DemoRouteId;
  /** Steps done of the route's, while playing. */
  step: number;
  steps: number;
  preparing: boolean;
}

export interface DemoDeps {
  /** Open the route in the Tour card (its line on the map, its looks for `look`). */
  openRoute(id: string, look: string | null): Promise<DemoStop[]>;
  settings(): DemoSettings;
  apply(s: DemoSettings): void;
  /** Load what these stops need (depth, rider patch, look, photo). Resolves when ready. */
  prepare(panoIds: string[], signal: AbortSignal): Promise<void>;
  /** Go to the first stop (no walk), looking along `yaw`. */
  start(panoId: string, yaw: number, signal: AbortSignal): Promise<void>;
  /** One walk step to this pano. */
  walk(panoId: string): void;
  /** Walk as if ↑ were held (steps cruise through panos), or let go. */
  hold(on: boolean): void;
  current(): PanoMetadata | null;
  activity?: { set(id: string, label: string, progress?: number, cancel?: () => void): void; end(id: string): void };
  onError?(err: unknown): void;
  render(state: DemoState): void;
}

export class DemoPlayer {
  private spec: DemoSpec | null = null;
  private stops: DemoStop[] = [];
  private saved: DemoSettings | null = null;
  private ctl: AbortController | null = null;
  private preparing = false;
  private stepAt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private seq = 0;
  private route: DemoRouteId = DEMO_ROUTE;

  constructor(private readonly d: DemoDeps) {}

  get playing(): boolean {
    return this.spec !== null;
  }

  get state(): DemoState {
    const i = this.index(this.d.current());
    return {
      playing: this.spec?.id ?? null,
      route: this.route,
      step: Math.max(0, i),
      steps: Math.max(0, this.stops.length - 1),
      preparing: this.preparing,
    };
  }

  private index(meta: PanoMetadata | null): number {
    return meta ? this.stops.findIndex((s) => s.panoId === meta.panoId) : -1;
  }

  /** Which route the demos walk; a demo playing stops. */
  setRoute(id: DemoRouteId): void {
    if (id === this.route) return;
    this.stop();
    this.route = id;
    this.render();
  }

  async play(id: DemoSpec['id']): Promise<void> {
    const spec = DEMOS.find((s) => s.id === id);
    if (!spec) return;
    this.stop();
    const ctl = new AbortController();
    this.ctl = ctl;
    this.spec = spec;
    this.saved = this.d.settings();
    const activityId = `demo:${++this.seq}`;
    this.preparing = true;
    this.render();
    try {
      this.d.apply({
        walk: spec.walk,
        hideRider: spec.hideRider,
        matchColours: spec.matchColours,
        motionBlur: spec.motionBlur,
        look: spec.look,
        detail: spec.detail,
      });
      this.d.activity?.set(activityId, `Demo: ${spec.label} · preparing`, undefined, () => this.stop());
      this.stops = await this.d.openRoute(this.route, spec.look);
      if (ctl.signal.aborted || this.stops.length < 2) return;
      const [a, b] = this.stops as [DemoStop, DemoStop];
      await this.d.start(a.panoId, bearingDeg(a, b), ctl.signal);
      await this.d.prepare(
        this.stops.slice(0, PREPARE_AHEAD + 2).map((s) => s.panoId),
        ctl.signal,
      );
      if (ctl.signal.aborted) return;
      this.preparing = false;
      this.d.activity?.end(activityId);
      this.render();
      this.d.hold(true);
      this.next();
    } catch (err) {
      if (!ctl.signal.aborted) {
        this.d.onError?.(err);
        this.stop();
      }
    } finally {
      this.d.activity?.end(activityId);
    }
  }

  /**
   * A pano arrived while a demo plays: take the next step (app.ts asks instead of picking
   * the link ahead). Returns false when no demo is playing.
   */
  continue(): boolean {
    if (!this.spec || this.preparing) return false;
    this.render();
    clearTimeout(this.timer);
    // The jump has no motion: it waits as long as the depth warp's step takes, so both
    // demos cover the street at the same pace.
    const i = this.index(this.d.current());
    const step = this.stops[i + 1];
    const wait =
      this.spec.walk === 'jump' && step
        ? (haversineM(this.stops[i]!, step) / DEMO_SPEED_MPS) * 1000 -
          (performance.now() - this.stepAt)
        : 0;
    // A depth step starts in this task, so the walk chains without a still frame at the pano
    // (a timer lands a frame late about every other step: a hitch once a second).
    if (wait <= 0) this.next();
    else this.timer = setTimeout(() => this.next(), wait);
    return true;
  }

  /** The stop after `panoId` on the playing demo's route (for preloading), or null. */
  after(panoId: string, n = 1): string[] {
    if (!this.spec) return [];
    const i = this.stops.findIndex((s) => s.panoId === panoId);
    return i < 0 ? [] : this.stops.slice(i + 1, i + 1 + n).map((s) => s.panoId);
  }

  private next(): void {
    if (!this.spec) return;
    const i = this.index(this.d.current());
    const step = this.stops[i + 1];
    if (i < 0 || !step) return this.finish();
    // The last step brakes onto the final stop.
    if (i + 2 >= this.stops.length) this.d.hold(false);
    this.stepAt = performance.now();
    void this.d
      .prepare(this.after(step.panoId, PREPARE_AHEAD), this.ctl?.signal ?? new AbortController().signal)
      .catch(() => undefined);
    this.d.walk(step.panoId);
  }

  private finish(): void {
    this.stop();
  }

  /** Stop playing; the owner's settings come back (the look stays on screen). */
  stop(): void {
    clearTimeout(this.timer);
    this.ctl?.abort();
    this.ctl = null;
    if (this.spec) this.d.hold(false);
    if (this.saved) this.d.apply({ ...this.saved, look: this.spec ? this.spec.look : this.saved.look });
    this.saved = null;
    this.spec = null;
    this.preparing = false;
    this.render();
  }

  private render(): void {
    this.d.render(this.state);
  }
}
