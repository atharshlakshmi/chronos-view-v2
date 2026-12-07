import type { BackendClient, JobStatus, LookInfo, LookParams } from '../backend/client';
import { haversineM } from '../core/geo';
import { isAbortError } from '../core/http';
import { Lru } from '../core/lru';
import type { PanoLink, PanoMetadata } from '../core/types';
import { pickLinkFrom } from '../viewer/navArrows';
import type { SunPosition } from '../weather/sun';
import type { Mat3 } from '../viewer/viewMath';
import { effectsFor, NO_EFFECTS, type LookEffects } from './effects';
import {
  DEFAULT_VIBE,
  findLook,
  findLookOrLegacy,
  hasLook,
  isBorrowed,
  isPreset,
  lookRank,
  MAX_PROMPT,
  lookParams,
  placeOf,
  vibeLabel,
  type Vibe,
} from './params';

/** Served read-only by the Vite dev plugin: stored looks work with the backend offline. */
const LOCAL_ROUTE = '/__chronos/panos';
/** A pano's list of looks is re-read after this long (a tour may be adding to it). */
const LIST_TTL_MS = 4000;
const PREF_KEY = 'chronos.vibe';
// v3 (12-01): the sliders are back; blends saved while they were hidden start fresh.
const BLEND_KEY = 'chronos.lookBlend.v3';
/** Styled neighbours this close lend their look (backend api/neighbours.py MAX_SOURCE_M). */
const NEAR_M = 30;
/** Borrowed looks start this long after arriving (keeps backend work off the walking path). */
const BORROW_DELAY_MS = 1500;
const MAX_BORROWING = 2;
/**
 * Stage 4c: a neighbour the look can't be borrowed for is made with this pano's look as the
 * reference only while more looks than this are left today.
 */
export const FOLLOW_RESERVE = 10;

/**
 * The link a step would take in each of four directions around `yaw` (ahead, right,
 * behind, left), as the arrows pick them; each pano once.
 */
export function linksAround(links: readonly PanoLink[], yaw: number): PanoLink[] {
  const out: PanoLink[] = [];
  for (const turn of [0, 180, 90, 270]) {
    const l = pickLinkFrom(links, yaw + turn);
    if (l && l.distanceM <= NEAR_M && !out.includes(l)) out.push(l);
  }
  return out;
}

/** What borrow() did: the pano has a look now, the backend refused, or it didn't ask. */
type Borrowed = 'have' | 'refused' | 'skipped';

/**
 * How a look is shown over the photo (viewer only; not part of the look's params). A look
 * starts whole (amount 1, detail 0: the picture as made); the Options sliders change it.
 */
export interface LookBlend {
  /** 0 = photo, 1 = the look. */
  amount: number;
  /** 0 = the look as made, 1 = the photo's fine detail on the look's tones. */
  detail: number;
  /** Fog, wet ground and falling snow or rain. */
  effects: boolean;
}

export const DEFAULT_BLEND: LookBlend = { amount: 1, detail: 0, effects: true };

export type LookStatus =
  | { kind: 'none' }
  /**
   * legacy: an older full-repaint look stands in for the weather version. borrowed: the look
   * shown was baked from the neighbours' looks (no model call); a real one can be made.
   */
  | {
      kind: 'ready';
      label: string;
      showing: boolean;
      legacy?: boolean;
      borrowed?: boolean;
      canGenerate?: boolean;
    }
  | { kind: 'missing'; label: string; canGenerate: boolean; reason?: string }
  | { kind: 'working'; label: string; progress: number; message: string };

/** Stage 5b: can the backend make hosted looks, and how many are left today. */
export interface HostedState {
  /** The backend has the Cloudflare keys. */
  available: boolean;
  /** Looks left in today's free allowance (null: unknown). */
  left: number | null;
}

/** Neurons for one hosted look with its seam pass (pipeline/hosted.py, klein-4b, 1024×512). */
export const NEURONS_PER_LOOK = 115;

export interface LooksView {
  render(state: {
    vibe: Vibe;
    status: LookStatus;
    online: boolean;
    showLook: boolean;
    blend: LookBlend;
    hosted: HostedState;
  }): void;
}

/** When the free allowance resets (00:00 UTC), in the viewer's local time. */
export function quotaResetTime(now = new Date()): string {
  const reset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return reset.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export interface LooksDeps {
  backend: () => BackendClient | null;
  /** The pano's image to upload (the backend has no copy of Mapillary panos). */
  image: (meta: PanoMetadata) => Promise<Blob | null>;
  /** Local panos: let the backend read data/panos/<id>/equirect.jpg instead of uploading. */
  preferStored: (meta: PanoMetadata) => boolean;
  rotation: (meta: PanoMetadata) => Mat3;
  captureSun: (meta: PanoMetadata) => SunPosition;
  /**
   * Show a look over a pano that is on screen, or null to fade back to the photo
   * (viewer.setLook). `reveal`: grow it in (a new or newly chosen look).
   */
  display: (panoId: string, bitmap: ImageBitmap | null, reveal: boolean) => void;
  /** The blend settings changed (viewer.setLookStyle / setEffects). */
  onBlend?: (blend: LookBlend, effects: LookEffects) => void;
  current: () => PanoMetadata | null;
  activity?: {
    set(id: string, label: string, progress?: number, cancel?: () => void): void;
    end(id: string): void;
  };
  onError?: (err: unknown) => void;
  /**
   * Panos near this one (its links, the pano on screen and its links, recently visited), for
   * looks that take after styled neighbours (12-01). Without it every look stands alone.
   */
  nearby?: (meta: PanoMetadata) => Promise<PanoMetadata[]>;
  /** Where the view looks (the links around it get the look too, Stage 4c). */
  viewYaw?: () => number;
  /** Depth for a pano (a borrowed look needs it), true once it's there. */
  depthFor?: (meta: PanoMetadata) => Promise<boolean>;
  /** No looks are made for the neighbours meanwhile (a demo is playing). */
  paused?: () => boolean;
  fetchImpl?: typeof fetch;
  store?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

interface Running {
  jobId: string | null;
  panoId: string;
  params: LookParams;
  label: string;
  progress: number;
  message: string;
  ctl: AbortController;
}

interface Listing {
  looks: LookInfo[];
  /** Where the files are: the Vite dev store or the backend. */
  from: 'local' | 'backend';
  at: number;
}

/**
 * Stage 5 looks: the chosen vibe, finding stored looks for a pano (dev store first, so they
 * work offline; then the backend), generating missing ones as backend jobs, and the
 * before/after toggle. Fails soft: without a backend only stored looks show.
 */
export class LooksController {
  vibe: Vibe;
  showLook = true;
  blend: LookBlend;
  private online = false;
  private hosted: HostedState = { available: true, left: null };
  private readonly lists = new Map<string, Listing>();
  private readonly blobs = new Lru<string, Blob>(24);
  private readonly running = new Map<string, Running>();
  /** What is on screen for the current pano: the look's key, or null for the photo. */
  private shown: { panoId: string; key: string | null } | null = null;
  private seq = 0;
  /** Borrowed looks being made (by pano and params), and ones the backend refused. */
  private readonly borrowing = new Set<string>();
  private readonly noBorrow = new Set<string>();
  /** The pano (and look) whose neighbours are being given the look. */
  private following: string | null = null;
  private readonly fetchImpl: typeof fetch;
  /** Tours: a look chosen per stop from the route's manifest (undefined = not a tour stop). */
  private resolver: ((meta: PanoMetadata) => LookInfo | null | undefined) | null = null;

  constructor(
    private readonly d: LooksDeps,
    private readonly view: LooksView,
  ) {
    this.fetchImpl = d.fetchImpl ?? ((...a) => fetch(...a));
    this.vibe = { ...DEFAULT_VIBE, ...this.readPref(PREF_KEY) };
    // An unknown saved preset falls back to the photo; a typed look is kept (back 12-01).
    if (!isPreset(this.vibe.preset)) this.vibe.preset = null;
    this.vibe.prompt = this.vibe.preset
      ? ''
      : String(this.vibe.prompt ?? '')
          .trim()
          .slice(0, MAX_PROMPT);
    this.blend = { ...DEFAULT_BLEND, ...this.readPref(BLEND_KEY) };
  }

  /** The current vibe's depth effects (none for the photo or with effects off). */
  get effects(): LookEffects {
    // Photo (B) shows the original: no grade or weather on it.
    return this.active && this.showLook && this.blend.effects ? effectsFor(this.vibe) : NO_EFFECTS;
  }

  /** `save` false: a demo's own setting, not the owner's preference. */
  setBlend(b: Partial<LookBlend>, save = true): void {
    this.blend = { ...this.blend, ...b };
    if (save) this.writePref(BLEND_KEY, this.blend);
    this.d.onBlend?.(this.blend, this.effects);
    this.render();
  }

  get active(): boolean {
    return hasLook(this.vibe);
  }

  setResolver(fn: ((meta: PanoMetadata) => LookInfo | null | undefined) | null): void {
    this.resolver = fn;
  }

  /** Something changed outside (e.g. a tour finished a stop): re-show the current pano. */
  update(): void {
    void this.refresh(false, true);
  }

  setOnline(online: boolean): void {
    if (online === this.online) return;
    this.online = online;
    this.render();
  }

  /** From /health: hosted looks available, and Neurons used of today's allowance. */
  setHosted(available: boolean, quota?: { neurons: number; daily: number }): void {
    const left = quota
      ? Math.max(0, Math.floor((quota.daily - quota.neurons) / NEURONS_PER_LOOK))
      : null;
    if (available === this.hosted.available && left === this.hosted.left) return;
    this.hosted = { available, left };
    this.render();
  }

  /** Why a new look can't be made now, or null if it can. */
  private blocked(): string | null {
    if (!this.online) return 'Start the backend to make new looks.';
    if (!this.hosted.available) return 'New looks need the Cloudflare keys in .env (see README).';
    if (this.hosted.left === 0) {
      return `Today's free looks are used up; more after ${quotaResetTime()}.`;
    }
    return null;
  }

  paramsFor(meta: PanoMetadata, vibe: Vibe = this.vibe): LookParams {
    const sun =
      vibe.light === 'photo'
        ? null
        : vibe.light === 'capture'
          ? this.d.captureSun(meta)
          : vibe.customSun;
    return lookParams(vibe, sun, this.d.rotation(meta));
  }

  /** Stored look for this pano and the current vibe, or null. Never throws. */
  async lookFor(meta: PanoMetadata, signal?: AbortSignal): Promise<LookInfo | null> {
    if (!this.active) return null;
    const fromTour = this.resolver?.(meta);
    if (fromTour) return fromTour;
    const params = this.paramsFor(meta);
    const listing = await this.listing(meta.panoId, signal);
    let hit = listing ? findLookOrLegacy(listing.looks, params) : null;
    if ((!hit || hit.legacy) && listing && Date.now() - listing.at > LIST_TTL_MS) {
      this.lists.delete(meta.panoId);
      const fresh = await this.listing(meta.panoId, signal);
      hit = (fresh ? findLookOrLegacy(fresh.looks, params) : null) ?? hit;
    }
    return hit?.info ?? null;
  }

  /** The current vibe's look as a bitmap, if stored (walking shows it instead of the photo). */
  async bitmapFor(
    meta: PanoMetadata,
    signal?: AbortSignal,
  ): Promise<{ bitmap: ImageBitmap; key: string } | null> {
    if (!this.active || !this.showLook) return null;
    try {
      const info = await this.lookFor(meta, signal);
      if (!info) return null;
      const blob = await this.blob(info, signal);
      return blob ? { bitmap: await createImageBitmap(blob), key: info.key } : null;
    } catch (err) {
      if (!isAbortError(err)) console.warn('[looks]', err);
      return null;
    }
  }

  /** Fetch a nearby pano's stored look ahead of a step (Stage 4b D); never throws. */
  async prefetch(meta: PanoMetadata): Promise<void> {
    if (!this.active || !this.showLook) return;
    try {
      const info = await this.lookFor(meta);
      if (info) await this.blob(info);
    } catch {
      // the step loads it itself
    }
  }

  /** loadPano tells us what it put on screen. */
  noteShown(panoId: string, key: string | null): void {
    this.shown = { panoId, key };
  }

  isShowingLook(panoId: string): boolean {
    return this.shown?.panoId === panoId && this.shown.key !== null;
  }

  /** A pano is on screen: update the card (the look itself was chosen by loadPano). */
  async onShow(meta: PanoMetadata): Promise<void> {
    this.render();
    if (!this.active) return;
    const info = await this.lookFor(meta).catch(() => null);
    if (this.d.current()?.panoId !== meta.panoId) return;
    if (info && this.showLook && this.shown?.key !== info.key) await this.showOn(meta, info, true);
    this.render();
  }

  setVibe(v: Partial<Vibe>, generate = true): void {
    this.vibe = { ...this.vibe, ...v };
    this.writePref(PREF_KEY, this.vibe);
    this.showLook = true;
    this.d.onBlend?.(this.blend, this.effects);
    void this.refresh(generate, true);
  }

  setShowLook(on: boolean): void {
    this.showLook = on;
    this.d.onBlend?.(this.blend, this.effects);
    void this.refresh(false, false);
  }

  /**
   * Re-show the current pano for the current vibe; optionally start a missing look.
   * `reveal`: a look that appears grows in (a new choice), else it fades (Photo/Look).
   */
  private async refresh(generate: boolean, reveal: boolean): Promise<void> {
    this.render();
    const meta = this.d.current();
    if (!meta) return;
    const info = this.active ? await this.lookFor(meta).catch(() => null) : null;
    if (this.d.current()?.panoId !== meta.panoId) return;
    if (info && this.showLook) {
      await this.showOn(meta, info, reveal);
      this.followSoon(meta);
    } else this.showOriginal(meta);
    if (!info && generate && this.active && !this.blocked()) void this.generate();
    this.render();
  }

  private async showOn(meta: PanoMetadata, info: LookInfo, reveal: boolean): Promise<void> {
    if (this.shown?.panoId === meta.panoId && this.shown.key === info.key) return;
    const blob = await this.blob(info).catch(() => null);
    if (!blob || this.d.current()?.panoId !== meta.panoId) return;
    this.d.display(meta.panoId, await createImageBitmap(blob), reveal);
    this.shown = { panoId: meta.panoId, key: info.key };
  }

  private showOriginal(meta: PanoMetadata): void {
    if (!this.isShowingLook(meta.panoId)) return;
    this.d.display(meta.panoId, null, false);
    this.shown = { panoId: meta.panoId, key: null };
  }

  /**
   * Styled panos near `meta` (within NEAR_M) whose look the model made for the current vibe,
   * nearest first. Never throws.
   */
  async styledNear(
    meta: PanoMetadata,
    signal?: AbortSignal,
  ): Promise<{ meta: PanoMetadata; info: LookInfo }[]> {
    if (!this.d.nearby || !this.active) return [];
    try {
      const near = (await this.d.nearby(meta))
        .map((m) => ({ m, d: haversineM(meta, m) }))
        .filter((x) => x.d <= NEAR_M && x.m.panoId !== meta.panoId)
        .sort((a, b) => a.d - b.d);
      const out: { meta: PanoMetadata; info: LookInfo }[] = [];
      for (const { m } of near) {
        const listing = await this.listing(m.panoId, signal);
        const hit = listing ? findLook(listing.looks, this.paramsFor(m)) : null;
        if (hit && lookRank(hit) === 0) out.push({ meta: m, info: hit });
      }
      return out;
    } catch (err) {
      if (isAbortError(err)) throw err;
      return [];
    }
  }

  /**
   * After arriving at a pano (links known): borrow a look for it if it has none, then for the
   * nearest links, so walking on shows a look that matches instead of the photo. Borrowed
   * looks need no model call; they start BORROW_DELAY_MS after arrival.
   */
  onArrive(meta: PanoMetadata): void {
    this.followSoon(meta);
  }

  /**
   * Stage 4c (owner: "it shouldn't change to normal when I move"): once this pano shows a
   * look, the panos one step ahead, behind, left and right get it too, borrowed from the
   * styled panos nearby (no quota), or made with a styled neighbour's look as the reference
   * when borrowing is refused (only while more than FOLLOW_RESERVE looks are left today).
   * Starts BORROW_DELAY_MS after arriving, and only if we're still here.
   */
  private followSoon(meta: PanoMetadata): void {
    if (!this.active || !this.online || !this.d.nearby || this.d.paused?.()) return;
    setTimeout(() => {
      if (this.d.current()?.panoId === meta.panoId && !this.d.paused?.())
        void this.followAround(meta);
    }, BORROW_DELAY_MS);
  }

  private async followAround(meta: PanoMetadata): Promise<void> {
    const key = `${meta.panoId}|${JSON.stringify(this.paramsFor(meta))}`;
    if (this.following === key) return;
    this.following = key;
    const still = (): boolean =>
      this.following === key && this.active && this.d.current()?.panoId === meta.panoId;
    try {
      await this.borrow(meta);
      const ids = linksAround(meta.links, this.d.viewYaw?.() ?? meta.heading).map((l) => l.panoId);
      const near = await this.d.nearby!(meta).catch(() => []);
      const metas = ids
        .map((id) => near.find((m) => m.panoId === id))
        .filter((m): m is PanoMetadata => !!m);
      for (const m of metas) {
        if (!still()) return;
        if (this.d.depthFor && !(await this.d.depthFor(m).catch(() => false))) continue;
        if (!still() || (await this.borrow(m)) !== 'refused') continue;
        if (this.canSpend() && (await this.lookFor(meta))) await this.generate(m, true);
      }
    } finally {
      if (this.following === key) this.following = null;
    }
  }

  /** A look may be made for a neighbour in the background (Stage 4c). */
  private canSpend(): boolean {
    return !this.blocked() && (this.hosted.left === null || this.hosted.left > FOLLOW_RESERVE);
  }

  /** True while looks are being made or borrowed (scripts wait for this). */
  get busy(): boolean {
    return this.running.size > 0 || this.borrowing.size > 0 || this.following !== null;
  }

  /** Ask the backend to bake a look for `meta` from its styled neighbours (if it has none). */
  async borrow(meta: PanoMetadata): Promise<Borrowed> {
    const backend = this.d.backend();
    if (!backend || !this.online || !this.active || this.borrowing.size >= MAX_BORROWING)
      return 'skipped';
    const params = this.paramsFor(meta);
    const runKey = `${meta.panoId}|${JSON.stringify(params)}`;
    if (this.borrowing.has(runKey)) return 'skipped';
    this.borrowing.add(runKey);
    try {
      if (await this.lookFor(meta)) return 'have';
      const sources = (await this.styledNear(meta)).slice(0, 4);
      const tried = `${runKey}|${sources.map((s) => s.info.key).join(',')}`;
      if (!sources.length || this.noBorrow.has(tried)) return 'refused';
      let info: LookInfo;
      try {
        const res = await backend.borrowLook(
          placeOf(meta),
          params,
          sources.map((s) => placeOf(s.meta, s.info.key)),
        );
        info =
          res.status === 'done'
            ? res.look
            : await backend.waitForJob<LookInfo>(res.job.id, { intervalMs: 700 });
      } catch (err) {
        // 409: the neighbours saw too little of this view; job errors: same, quietly.
        this.noBorrow.add(tried);
        if (!isAbortError(err)) console.debug('[looks] no borrowed look:', err);
        return isAbortError(err) ? 'skipped' : 'refused';
      }
      this.remember(meta.panoId, info);
      const cur = this.d.current();
      if (cur?.panoId === meta.panoId && this.showLook && !this.isShowingLook(cur.panoId)) {
        const hit = await this.lookFor(cur);
        if (hit?.key === info.key) await this.showOn(cur, info, false);
      }
      this.render();
      return 'have';
    } finally {
      this.borrowing.delete(runKey);
    }
  }

  /**
   * Make the current vibe's look for a pano (the current one by default) on the backend.
   * `quiet`: a neighbour's, made in the background (no error toast).
   */
  async generate(meta: PanoMetadata | null = this.d.current(), quiet = false): Promise<void> {
    const backend = this.d.backend();
    if (!meta || !this.active || !backend) return;
    const params = this.paramsFor(meta);
    const runKey = `${meta.panoId}|${JSON.stringify(params)}`;
    if (this.running.has(runKey)) return;
    const label = vibeLabel(this.vibe);
    const run: Running = {
      jobId: null,
      panoId: meta.panoId,
      params,
      label,
      progress: 0,
      message: 'starting',
      ctl: new AbortController(),
    };
    this.running.set(runKey, run);
    const activityId = `look:${meta.panoId}:${++this.seq}`;
    const started = Date.now();
    const report = (): void => {
      this.d.activity?.set(activityId, this.activityLabel(run, started), run.progress, () =>
        this.cancelRun(run),
      );
      this.render();
    };
    report();
    try {
      // A styled neighbour lends its look as the reference, so this one matches the street.
      const ref = (await this.styledNear(meta, run.ctl.signal))[0];
      const near = ref
        ? { at: placeOf(meta), reference: placeOf(ref.meta, ref.info.key) }
        : undefined;
      let res = await this.request(backend, meta, params, null, run.ctl.signal, near);
      if (res === 'needs-image') {
        const image = await this.d.image(meta);
        res = await this.request(backend, meta, params, image, run.ctl.signal, near);
      }
      if (res === 'needs-image') throw new Error('The backend has no copy of this pano');
      let info: LookInfo;
      if (res.status === 'done') info = res.look;
      else {
        run.jobId = res.job.id;
        info = await backend.waitForJob<LookInfo>(res.job.id, {
          signal: run.ctl.signal,
          intervalMs: 700,
          onProgress: (j: JobStatus<LookInfo>) => {
            run.progress = j.progress;
            run.message = j.status === 'queued' ? 'queued' : j.message;
            report();
          },
        });
      }
      this.remember(meta.panoId, info);
      const cur = this.d.current();
      if (cur?.panoId === meta.panoId && this.showLook && findLook([info], this.paramsFor(cur))) {
        await this.showOn(cur, info, !this.isShowingLook(cur.panoId));
        if (!quiet) this.followSoon(cur);
      }
    } catch (err) {
      if (!isAbortError(err) && !quiet) this.d.onError?.(err);
      else if (!isAbortError(err)) console.debug('[looks] no look for a neighbour:', err);
    } finally {
      this.running.delete(runKey);
      this.d.activity?.end(activityId);
      this.render();
    }
  }

  /** Cancel the look being made for the current pano (if any). */
  cancel(): void {
    const meta = this.d.current();
    for (const run of this.running.values()) {
      if (run.panoId === meta?.panoId) this.cancelRun(run);
    }
  }

  private cancelRun(run: Running): void {
    if (run.jobId) void this.d.backend()?.cancelJob(run.jobId);
    run.ctl.abort();
  }

  private async request(
    backend: BackendClient,
    meta: PanoMetadata,
    params: LookParams,
    image: Blob | null,
    signal: AbortSignal,
    near?: Parameters<BackendClient['requestLook']>[4],
  ): Promise<Awaited<ReturnType<BackendClient['requestLook']>> | 'needs-image'> {
    // Without an image the backend answers from its cache or its stored copy (404 if none).
    if (!image && !this.d.preferStored(meta)) {
      const listing = await this.listing(meta.panoId, signal);
      const hit = listing ? findLook(listing.looks, params) : null;
      if (!hit || isBorrowed(hit)) return 'needs-image';
    }
    try {
      return await backend.requestLook(meta.panoId, params, image, signal, near);
    } catch (err) {
      if (!image && (err as { status?: number }).status === 404) return 'needs-image';
      throw err;
    }
  }

  private activityLabel(run: Running, started: number): string {
    const step = /step (\d+)\/(\d+)/.exec(run.message);
    let text = `Styling: ${run.label}`;
    if (run.message === 'queued') return `${text} (queued)`;
    if (step) {
      text += ` · step ${step[1]}/${step[2]}`;
      const elapsed = (Date.now() - started) / 1000;
      if (run.progress > 0.3) {
        const left = (elapsed / run.progress) * (1 - run.progress);
        text += ` · ~${left < 60 ? `${Math.max(5, Math.round(left / 5) * 5)} s` : `${Math.round(left / 60)} min`}`;
      }
    } else if (run.message) text += ` · ${run.message}`;
    return text;
  }

  private remember(panoId: string, info: LookInfo): void {
    const l = this.lists.get(panoId);
    const looks = [info, ...(l?.looks ?? []).filter((x) => x.key !== info.key)];
    this.lists.set(panoId, { looks, from: l?.from ?? 'backend', at: Date.now() });
  }

  private async listing(panoId: string, signal?: AbortSignal): Promise<Listing | null> {
    const cached = this.lists.get(panoId);
    if (cached) return cached;
    let listing: Listing | null = null;
    try {
      const res = await this.fetchImpl(
        `${LOCAL_ROUTE}/${encodeURIComponent(panoId)}/looks/index.json?optional`,
        { signal },
      );
      if (res.status === 200) {
        const body = (await res.json()) as { looks?: LookInfo[] };
        listing = { looks: body.looks ?? [], from: 'local', at: Date.now() };
      } else if (res.status === 204) listing = { looks: [], from: 'local', at: Date.now() };
    } catch (err) {
      if (isAbortError(err)) throw err;
    }
    const backend = this.d.backend();
    if ((!listing || listing.looks.length === 0) && backend) {
      try {
        listing = {
          looks: await backend.listLooks(panoId, signal),
          from: 'backend',
          at: Date.now(),
        };
      } catch (err) {
        if (isAbortError(err)) throw err;
      }
    }
    if (listing) this.lists.set(panoId, listing);
    return listing;
  }

  private async blob(info: LookInfo, signal?: AbortSignal): Promise<Blob | null> {
    const hit = this.blobs.get(info.key);
    if (hit) return hit;
    const listing = this.lists.get(info.panoId);
    const local = `${LOCAL_ROUTE}/${encodeURIComponent(info.panoId)}/looks/${info.key}.jpg`;
    const backend = this.d.backend();
    const urls = listing?.from === 'backend' && backend ? [] : [local];
    if (backend) urls.push(`${backend.baseUrl}${info.url}`);
    for (const url of urls) {
      try {
        const res = await this.fetchImpl(url, { signal });
        if (!res.ok) continue;
        const blob = await res.blob();
        this.blobs.set(info.key, blob);
        return blob;
      } catch (err) {
        if (isAbortError(err)) throw err;
      }
    }
    return null;
  }

  private status(): LookStatus {
    const meta = this.d.current();
    if (!this.active || !meta) return { kind: 'none' };
    const label = vibeLabel(this.vibe);
    const params = this.paramsFor(meta);
    for (const run of this.running.values()) {
      if (run.panoId === meta.panoId && JSON.stringify(run.params) === JSON.stringify(params)) {
        return { kind: 'working', label, progress: run.progress, message: run.message };
      }
    }
    const listing = this.lists.get(meta.panoId);
    const found = listing ? findLookOrLegacy(listing.looks, params) : null;
    if (this.resolver?.(meta) || found) {
      return {
        kind: 'ready',
        label,
        showing: this.isShowingLook(meta.panoId),
        legacy: !this.resolver?.(meta) && !!found?.legacy,
        borrowed: !this.resolver?.(meta) && !!found && isBorrowed(found.info),
        canGenerate: !this.blocked(),
      };
    }
    const reason = this.blocked();
    return { kind: 'missing', label, canGenerate: !reason, reason: reason ?? undefined };
  }

  render(): void {
    this.view.render({
      vibe: this.vibe,
      status: this.status(),
      online: this.online,
      showLook: this.showLook,
      blend: this.blend,
      hosted: this.hosted,
    });
  }

  private readPref<T>(key: string): Partial<T> {
    try {
      const raw = (this.d.store === undefined ? localStorage : this.d.store)?.getItem(key);
      return raw ? (JSON.parse(raw) as Partial<T>) : {};
    } catch {
      return {};
    }
  }

  private writePref(key: string, value: unknown): void {
    try {
      (this.d.store === undefined ? localStorage : this.d.store)?.setItem(
        key,
        JSON.stringify(value),
      );
    } catch {
      // private mode: not remembered
    }
  }
}
