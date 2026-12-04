import type {
  BackendClient,
  Consistency,
  JobStatus,
  LookInfo,
  Route,
  RouteLook,
  TourResult,
  TourStop,
  TourVibe,
} from '../backend/client';
import { angleDiffDeg, haversineM, type LatLng } from '../core/geo';
import { isAbortError } from '../core/http';
import type { PanoMetadata } from '../core/types';
import type { RouteStop } from '../map/MapView';
import type { Vibe } from '../looks/params';
import { hasLook, LOOK_ENGINE, vibeLabel } from '../looks/params';
import type { PanoSource } from '../sources/PanoSource';
import type { SunPosition } from '../weather/sun';

/** Same cap as the backend (tour_service.MAX_STOPS). */
export const MAX_STOPS = 25;
const ROUTES_ROUTE = '/__chronos/routes';
const AUTOPLAY_PAUSE_MS = 2500;
const CONSISTENCY_KEY = 'chronos.tour.consistency';

export interface RouteSummary {
  id: string;
  name: string;
  stops: number;
}

export interface TourState {
  route: Route | null;
  routes: RouteSummary[];
  recording: boolean;
  /** Index of the current pano on the route, or -1. */
  index: number;
  lengthM: number;
  activeLook: RouteLook | null;
  job: { progress: number; message: string; done: number } | null;
  playing: boolean;
  online: boolean;
  canGenerate: boolean;
  vibeLabel: string;
  /** The look picked for the tour (a preset id), or null for the photo. */
  preset: string | null;
  consistency: Consistency;
  /** Stops of the route that have the active look. */
  readyStops: number;
}

export interface TourView {
  render(state: TourState): void;
}

export interface TourDeps {
  backend: () => BackendClient | null;
  source: () => PanoSource;
  current: () => PanoMetadata | null;
  /** Load a pano (walk if near, else fly). Resolves once it is on screen. */
  goTo: (panoId: string, walk: boolean) => Promise<void>;
  map: { setRoute(stops: RouteStop[]): void; flyTo(p: LatLng, zoom?: number): void };
  vibe: () => Vibe;
  setVibe: (v: Partial<Vibe>) => void;
  captureSun: (meta: PanoMetadata) => SunPosition;
  /** Re-show the current pano's look (a stop finished, or the route look changed). */
  looksChanged: () => void;
  activity?: {
    set(id: string, label: string, progress?: number, cancel?: () => void): void;
    end(id: string): void;
  };
  onError?: (err: unknown) => void;
  fetchImpl?: typeof fetch;
}

export function toStop(meta: PanoMetadata): TourStop {
  return {
    panoId: meta.panoId,
    lat: meta.lat,
    lng: meta.lng,
    heading: meta.heading,
    rotation: meta.pose?.rotation ?? null,
    capturedAt: meta.capturedAt,
    attribution: meta.attribution,
  };
}

export function routeLength(stops: readonly LatLng[]): number {
  let m = 0;
  for (let i = 1; i < stops.length; i++) m += haversineM(stops[i - 1]!, stops[i]!);
  return m;
}

/** Tours are made from presets only (a typed look is one pano's; 12-01, PLAN). */
function tourable(v: Vibe): boolean {
  return hasLook(v) && !!v.preset;
}

function sameVibe(l: RouteLook, v: Vibe, consistency: Consistency): boolean {
  return (
    (l.vibe.preset ?? null) === (v.preset ?? null) &&
    (l.vibe.prompt ?? '') === v.prompt.trim() &&
    // Stage 5b: only looks from the hosted model (older local tour looks are not reused).
    (l.vibe.engine ?? null) === LOOK_ENGINE &&
    (l.consistency ?? null) === (consistency ?? null)
  );
}

/** The route's look for the picked look and consistency (newest first; a running job's
 * partial look comes first). */
export function lookForVibe(route: Route, v: Vibe, consistency: Consistency): RouteLook | null {
  return route.looks.find((l) => sameVibe(l, v, consistency)) ?? null;
}

function loadConsistency(): Consistency {
  try {
    const c = localStorage.getItem(CONSISTENCY_KEY);
    return c === 'none' ? null : 'shared';
  } catch {
    return 'shared';
  }
}

/**
 * Stage 6 tours: build a route (record a walk, or follow the street ahead), save it,
 * generate the chosen look for every stop as one backend job (stops become walkable as they
 * finish), and play it back. Stored route looks show without the backend.
 */
export class TourController {
  route: Route | null = null;
  private routes: RouteSummary[] = [];
  private recording = false;
  private job: {
    id: string;
    progress: number;
    message: string;
    done: number;
    vibe: TourVibe | null;
    consistency: Consistency;
  } | null = null;
  /** Stops the last tour job couldn't make (no image, etc.). */
  private failed = new Set<string>();
  /** How the next tour look is made, and which made look is shown. */
  private consistency: Consistency = loadConsistency();
  /** The user stopped the running tour (its "cancelled" status is not an error). */
  private cancelled = false;
  private playing = false;
  private playTimer: ReturnType<typeof setTimeout> | undefined;
  private online = false;
  private seq = 0;
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly d: TourDeps,
    private readonly view: TourView,
  ) {
    this.fetchImpl = d.fetchImpl ?? ((...a) => fetch(...a));
  }

  setOnline(online: boolean): void {
    if (online === this.online) return;
    this.online = online;
    void this.refreshRoutes();
  }

  // ---------------------------------------------------------------- looks on the route

  get activeLook(): RouteLook | null {
    return this.route ? lookForVibe(this.route, this.d.vibe(), this.consistency) : null;
  }

  /** For LooksController: this stop's look on the active route look (undefined = no tour). */
  resolveLook(meta: PanoMetadata): LookInfo | null | undefined {
    const look = this.activeLook;
    if (!look || !hasLook(this.d.vibe())) return undefined;
    const stop = look.stops[meta.panoId];
    if (!stop) return undefined;
    return {
      panoId: meta.panoId,
      key: stop.key,
      url: stop.url,
      label: look.label,
      params: {
        preset: look.vibe.preset,
        prompt: look.vibe.prompt,
        seed: look.vibe.seed,
        strength: null,
        sun: null,
        steps: 25,
        size: look.vibe.size,
        engine: look.vibe.engine ?? null,
      },
    };
  }

  /** Pick the tour's look (a preset id, or null for the photo); also sets the Looks card. */
  pickLook(preset: string | null): void {
    this.d.setVibe({ preset, prompt: '' });
    this.vibeChanged();
    this.d.looksChanged();
  }

  /** Pick how tour looks are made and which one is shown. */
  setConsistency(c: Consistency): void {
    this.consistency = c;
    try {
      localStorage.setItem(CONSISTENCY_KEY, c ?? 'none');
    } catch {
      // private mode: the choice lasts for the session
    }
    this.vibeChanged();
    this.d.looksChanged();
  }

  // ---------------------------------------------------------------- routes

  async refreshRoutes(): Promise<void> {
    const byId = new Map<string, RouteSummary>();
    try {
      const res = await this.fetchImpl(ROUTES_ROUTE);
      if (res.ok) {
        for (const r of ((await res.json()) as { routes: Route[] }).routes) {
          byId.set(r.id, { id: r.id, name: r.name, stops: r.stops.length });
        }
      }
    } catch {
      // no dev store (production build): backend only
    }
    const backend = this.d.backend();
    if (backend) {
      try {
        for (const r of await backend.listRoutes()) byId.set(r.id, r);
      } catch {
        // offline: dev-store routes only
      }
    }
    this.routes = [...byId.values()].sort((a, b) =>
      a.id === 'demo' ? -1 : b.id === 'demo' ? 1 : a.name.localeCompare(b.name),
    );
    this.render();
  }

  private async fetchRoute(id: string): Promise<Route> {
    try {
      const res = await this.fetchImpl(`${ROUTES_ROUTE}/${encodeURIComponent(id)}.json`);
      if (res.ok) return (await res.json()) as Route;
    } catch {
      // fall through to the backend
    }
    const backend = this.d.backend();
    if (!backend) throw new Error(`Route ${id} is not available offline`);
    return backend.getRoute(id);
  }

  /** Open a saved route and go to its first stop (or stay, if already on it). */
  async open(id: string | null): Promise<void> {
    this.stopPlaying();
    this.recording = false;
    if (!id) return this.setRoute(null);
    try {
      const route = await this.fetchRoute(id);
      this.setRoute(route);
      // Nothing picked yet: show the route's newest hosted look, if it has one.
      const stored = route.looks.find((l) => (l.vibe.engine ?? null) === LOOK_ENGINE);
      if (!hasLook(this.d.vibe()) && stored) {
        this.consistency = stored.consistency === 'shared' ? 'shared' : null;
        this.pickLook(stored.vibe.preset);
      }
      if (this.indexOf(this.d.current()) < 0) await this.d.goTo(route.stops[0]!.panoId, false);
    } catch (err) {
      this.d.onError?.(err);
    }
    this.render();
  }

  private setRoute(route: Route | null): void {
    this.route = route;
    this.updateMap();
    this.d.looksChanged();
    this.render();
  }

  clear(): void {
    this.stopPlaying();
    this.recording = false;
    this.setRoute(null);
  }

  private newRoute(first: PanoMetadata, name: string): Route {
    const id = `r${Date.now().toString(36)}`;
    return { id, name, stops: [toStop(first)], looks: [] };
  }

  /** Start a route here; every pano you walk to is added (up to MAX_STOPS). */
  startRecording(): void {
    const cur = this.d.current();
    if (!cur) return;
    const when = new Date().toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    this.route = this.newRoute(cur, `My walk, ${when}`);
    this.recording = true;
    this.updateMap();
    this.render();
  }

  async stopRecording(): Promise<void> {
    this.recording = false;
    await this.save();
    this.render();
  }

  /** Build a route by stepping along the street in the view direction. */
  async followAhead(count: number, yawDeg: number): Promise<void> {
    const start = this.d.current();
    if (!start) return;
    this.stopPlaying();
    this.recording = false;
    const source = this.d.source();
    const id = `follow:${++this.seq}`;
    this.d.activity?.set(id, 'Tracing the street ahead');
    try {
      const metas: PanoMetadata[] = [start];
      let bearing = yawDeg;
      let here = start;
      const seen = new Set([start.panoId]);
      while (metas.length < Math.min(count, MAX_STOPS)) {
        const links = (await source.getLinks(here.panoId)).filter((l) => !seen.has(l.panoId));
        // Prefer the same sequence (one capture run), then anything within 50° of the way.
        const ahead = links
          .map((l) => ({ l, off: Math.abs(angleDiffDeg(bearing, l.heading)) }))
          .filter((x) => x.off < 50 && x.l.distanceM > 1.5 && x.l.distanceM < 25)
          .sort(
            (a, b) =>
              Number(b.l.kind !== 'nearby') - Number(a.l.kind !== 'nearby') || a.off - b.off,
          )[0];
        if (!ahead) break;
        const next = await source.getMetadata(ahead.l.panoId);
        seen.add(next.panoId);
        metas.push(next);
        bearing = ahead.l.heading;
        here = next;
        this.d.activity?.set(id, `Tracing the street ahead (${metas.length})`);
      }
      const route = this.newRoute(start, `Street ahead (${metas.length} stops)`);
      route.stops = metas.map(toStop);
      this.route = route;
      this.updateMap();
      await this.save();
    } catch (err) {
      if (!isAbortError(err)) this.d.onError?.(err);
    } finally {
      this.d.activity?.end(id);
      this.render();
    }
  }

  private async save(): Promise<void> {
    const backend = this.d.backend();
    if (!this.route || !backend || this.route.stops.length < 2) return;
    try {
      const saved = await backend.saveRoute(this.route);
      this.route = { ...this.route, looks: saved.looks };
      await this.refreshRoutes();
    } catch (err) {
      this.d.onError?.(err);
    }
  }

  // ---------------------------------------------------------------- generating

  private async tourVibe(route: Route): Promise<TourVibe> {
    // Stage 5b: hosted looks take only the preset and seed (no light or quality).
    void route;
    const v = this.d.vibe();
    return {
      preset: v.preset,
      prompt: '',
      seed: v.seed,
      size: 'standard',
      sun: null,
      engine: LOOK_ENGINE,
    };
  }

  /** Make the picked look for every stop, in walking order. */
  async generate(consistency: Consistency = this.consistency): Promise<void> {
    const backend = this.d.backend();
    const route = this.route;
    if (!backend || !route || this.job || !tourable(this.d.vibe())) return;
    this.recording = false;
    const activityId = `tour:${++this.seq}`;
    const label = vibeLabel(this.d.vibe());
    const n = route.stops.length;
    this.job = { id: '', progress: 0, message: 'starting', done: 0, vibe: null, consistency };
    this.failed.clear();
    this.cancelled = false;
    this.render();
    try {
      const vibe = await this.tourVibe(route);
      this.job.vibe = vibe;
      const job = await backend.startTour(route, vibe, consistency);
      this.job.id = job.id;
      const result = await backend.waitForJob<TourResult>(job.id, {
        intervalMs: 1000,
        onProgress: (j: JobStatus<TourResult>) =>
          this.onTourProgress(j, route, label, n, activityId),
      });
      this.mergeStops(route, vibe, consistency, label, result);
      for (const id of Object.keys(result.failed ?? {})) this.failed.add(id);
      // Reload the manifest the backend wrote (ids, mean warp error).
      this.route = await backend.getRoute(route.id).catch(() => this.route);
      await this.refreshRoutes();
    } catch (err) {
      if (!isAbortError(err) && !this.cancelled) this.d.onError?.(err);
    } finally {
      this.job = null;
      this.d.activity?.end(activityId);
      this.updateMap();
      this.d.looksChanged();
      this.render();
    }
  }

  private onTourProgress(
    j: JobStatus<TourResult>,
    route: Route,
    label: string,
    n: number,
    activityId: string,
  ): void {
    if (!this.job) return;
    const done = Object.keys(j.result?.stops ?? {}).length;
    const grew = done > this.job.done;
    this.job.progress = j.progress;
    this.job.message = j.status === 'queued' ? 'queued' : j.message;
    this.job.done = done;
    const step = /step (\d+)\/(\d+)/.exec(j.message);
    this.d.activity?.set(
      activityId,
      `Tour: ${label} · ${done}/${n} stops${step ? ` · step ${step[1]}/${step[2]}` : ''}`,
      j.progress,
      () => this.cancel(),
    );
    for (const id of Object.keys(j.result?.failed ?? {})) this.failed.add(id);
    if (grew && j.result && this.job.vibe) {
      // Stops become walkable as soon as they are done.
      this.mergeStops(route, this.job.vibe, this.job.consistency, label, j.result);
      this.d.looksChanged();
    }
    this.updateMap();
    this.render();
  }

  /** Fold (partial) job results into the route's look for the current vibe. */
  private mergeStops(
    route: Route,
    vibe: TourVibe,
    consistency: Consistency,
    label: string,
    result: TourResult,
  ): void {
    if (this.route?.id !== route.id) return;
    let look = this.route.looks.find((l) => l.id === 'pending') ?? null;
    if (!look) {
      look = { id: 'pending', label, vibe, consistency, stops: {}, meanWarpError: null };
      this.route = { ...this.route, looks: [look, ...this.route.looks] };
    }
    Object.assign(look.stops, result.stops ?? {});
  }

  cancel(): void {
    if (!this.job?.id) return;
    this.cancelled = true;
    void this.d.backend()?.cancelJob(this.job.id);
  }

  // ---------------------------------------------------------------- walking the route

  private indexOf(meta: PanoMetadata | null): number {
    if (!meta || !this.route) return -1;
    return this.route.stops.findIndex((s) => s.panoId === meta.panoId);
  }

  /** A pano arrived on screen (recording adds it; autoplay moves on). */
  onArrive(meta: PanoMetadata): void {
    if (this.recording && this.route) {
      const last = this.route.stops.at(-1);
      if (last?.panoId !== meta.panoId && this.route.stops.length < MAX_STOPS) {
        this.route.stops.push(toStop(meta));
        this.updateMap();
      }
      if (this.route.stops.length >= MAX_STOPS) void this.stopRecording();
    }
    if (this.playing) {
      clearTimeout(this.playTimer);
      this.playTimer = setTimeout(() => void this.step(1, true), AUTOPLAY_PAUSE_MS);
    }
    this.render();
  }

  async step(dir: 1 | -1, fromPlay = false): Promise<void> {
    if (!fromPlay) this.stopPlaying();
    const route = this.route;
    if (!route) return;
    const i = this.indexOf(this.d.current());
    const next = i < 0 ? 0 : i + dir;
    if (next < 0 || next >= route.stops.length) {
      this.stopPlaying();
      this.render();
      return;
    }
    await this.d.goTo(route.stops[next]!.panoId, i >= 0);
  }

  togglePlay(): void {
    if (this.playing) return this.stopPlaying();
    this.playing = true;
    this.render();
    void this.step(1, true);
  }

  private stopPlaying(): void {
    this.playing = false;
    clearTimeout(this.playTimer);
    this.render();
  }

  // ---------------------------------------------------------------- view

  private updateMap(): void {
    const route = this.route;
    if (!route) return this.d.map.setRoute([]);
    const look = this.activeLook;
    const failed = this.failed;
    this.d.map.setRoute(
      route.stops.map((s, i) => ({
        lat: s.lat,
        lng: s.lng,
        status: failed.has(s.panoId)
          ? 'failed'
          : look?.stops[s.panoId]
            ? 'ready'
            : this.job && i === (look ? Object.keys(look.stops).length : 0)
              ? 'working'
              : 'pending',
      })),
    );
  }

  render(): void {
    const v = this.d.vibe();
    const look = this.activeLook;
    const ids = new Set(this.route?.stops.map((s) => s.panoId));
    this.view.render({
      route: this.route,
      routes: this.routes,
      recording: this.recording,
      index: this.indexOf(this.d.current()),
      lengthM: this.route ? routeLength(this.route.stops) : 0,
      activeLook: look,
      job: this.job,
      playing: this.playing,
      online: this.online,
      canGenerate:
        this.online && !!this.route && this.route.stops.length > 0 && tourable(v) && !this.job,
      vibeLabel: tourable(v) ? vibeLabel(v) : '',
      preset: tourable(v) ? v.preset : null,
      consistency: this.consistency,
      readyStops: look ? Object.keys(look.stops).filter((id) => ids.has(id)).length : 0,
    });
  }

  /** Recompute map colours and the card (e.g. the Looks vibe changed). */
  vibeChanged(): void {
    this.updateMap();
    this.render();
  }
}
