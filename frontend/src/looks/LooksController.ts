import type { BackendClient, JobStatus, LookInfo, LookParams } from '../backend/client';
import { isAbortError } from '../core/http';
import { Lru } from '../core/lru';
import type { PanoMetadata } from '../core/types';
import type { SunPosition } from '../weather/sun';
import type { Mat3 } from '../viewer/viewMath';
import { DEFAULT_VIBE, findLook, hasLook, lookParams, vibeLabel, type Vibe } from './params';

/** Served read-only by the Vite dev plugin: stored looks work with the backend offline. */
const LOCAL_ROUTE = '/__chronos/panos';
/** A pano's list of looks is re-read after this long (a tour may be adding to it). */
const LIST_TTL_MS = 4000;
const PREF_KEY = 'chronos.vibe';

export type LookStatus =
  | { kind: 'none' }
  | { kind: 'ready'; label: string; showing: boolean }
  | { kind: 'missing'; label: string; canGenerate: boolean; reason?: string }
  | { kind: 'working'; label: string; progress: number; message: string };

export interface LooksView {
  render(state: { vibe: Vibe; status: LookStatus; online: boolean; showLook: boolean }): void;
}

export interface LooksDeps {
  backend: () => BackendClient | null;
  /** The pano's image to upload (the backend has no copy of Mapillary panos). */
  image: (meta: PanoMetadata) => Promise<Blob | null>;
  /** Local panos: let the backend read data/panos/<id>/equirect.jpg instead of uploading. */
  preferStored: (meta: PanoMetadata) => boolean;
  rotation: (meta: PanoMetadata) => Mat3;
  captureSun: (meta: PanoMetadata) => SunPosition;
  /** Put an image on screen for a pano that is showing (viewer.updateTexture). */
  display: (panoId: string, bitmap: ImageBitmap) => void;
  /** The original full image, for "before". */
  original: (meta: PanoMetadata) => Promise<ImageBitmap>;
  current: () => PanoMetadata | null;
  activity?: {
    set(id: string, label: string, progress?: number, cancel?: () => void): void;
    end(id: string): void;
  };
  onError?: (err: unknown) => void;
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
  private online = false;
  private readonly lists = new Map<string, Listing>();
  private readonly blobs = new Lru<string, Blob>(24);
  private readonly running = new Map<string, Running>();
  /** What is on screen for the current pano: the look's key, or null for the photo. */
  private shown: { panoId: string; key: string | null } | null = null;
  private seq = 0;
  private readonly fetchImpl: typeof fetch;
  /** Tours: a look chosen per stop from the route's manifest (undefined = not a tour stop). */
  private resolver: ((meta: PanoMetadata) => LookInfo | null | undefined) | null = null;

  constructor(
    private readonly d: LooksDeps,
    private readonly view: LooksView,
  ) {
    this.fetchImpl = d.fetchImpl ?? ((...a) => fetch(...a));
    this.vibe = { ...DEFAULT_VIBE, ...this.readPref() };
  }

  get active(): boolean {
    return hasLook(this.vibe);
  }

  setResolver(fn: ((meta: PanoMetadata) => LookInfo | null | undefined) | null): void {
    this.resolver = fn;
  }

  /** Something changed outside (e.g. a tour finished a stop): re-show the current pano. */
  update(): void {
    void this.refresh(false);
  }

  setOnline(online: boolean): void {
    if (online === this.online) return;
    this.online = online;
    this.render();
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
    let hit = listing ? findLook(listing.looks, params) : null;
    if (!hit && listing && Date.now() - listing.at > LIST_TTL_MS) {
      this.lists.delete(meta.panoId);
      const fresh = await this.listing(meta.panoId, signal);
      hit = fresh ? findLook(fresh.looks, params) : null;
    }
    return hit;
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
    if (info && this.showLook && this.shown?.key !== info.key) await this.showOn(meta, info);
    this.render();
  }

  setVibe(v: Partial<Vibe>, generate = true): void {
    this.vibe = { ...this.vibe, ...v };
    this.writePref();
    this.showLook = true;
    void this.refresh(generate);
  }

  setShowLook(on: boolean): void {
    this.showLook = on;
    void this.refresh(false);
  }

  /** Re-show the current pano for the current vibe; optionally start a missing look. */
  private async refresh(generate: boolean): Promise<void> {
    this.render();
    const meta = this.d.current();
    if (!meta) return;
    const info = this.active ? await this.lookFor(meta).catch(() => null) : null;
    if (this.d.current()?.panoId !== meta.panoId) return;
    if (info && this.showLook) await this.showOn(meta, info);
    else await this.showOriginal(meta);
    if (!info && generate && this.active && this.online) void this.generate();
    this.render();
  }

  private async showOn(meta: PanoMetadata, info: LookInfo): Promise<void> {
    const blob = await this.blob(info).catch(() => null);
    if (!blob || this.d.current()?.panoId !== meta.panoId) return;
    this.d.display(meta.panoId, await createImageBitmap(blob));
    this.shown = { panoId: meta.panoId, key: info.key };
  }

  private async showOriginal(meta: PanoMetadata): Promise<void> {
    if (!this.isShowingLook(meta.panoId)) return;
    const bmp = await this.d.original(meta);
    if (this.d.current()?.panoId !== meta.panoId) return bmp.close();
    this.d.display(meta.panoId, bmp);
    this.shown = { panoId: meta.panoId, key: null };
  }

  /** Make the current vibe's look for the current pano on the backend. */
  async generate(meta: PanoMetadata | null = this.d.current()): Promise<void> {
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
      let res = await this.request(backend, meta, params, null, run.ctl.signal);
      if (res === 'needs-image') {
        const image = await this.d.image(meta);
        res = await this.request(backend, meta, params, image, run.ctl.signal);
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
      if (cur?.panoId === meta.panoId && this.showLook && findLook([info], this.paramsFor(cur)))
        await this.showOn(cur, info);
    } catch (err) {
      if (!isAbortError(err)) this.d.onError?.(err);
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
  ): Promise<Awaited<ReturnType<BackendClient['requestLook']>> | 'needs-image'> {
    // Without an image the backend answers from its cache or its stored copy (404 if none).
    if (!image && !this.d.preferStored(meta)) {
      const listing = await this.listing(meta.panoId, signal);
      if (!listing || !findLook(listing.looks, params)) return 'needs-image';
    }
    try {
      return await backend.requestLook(meta.panoId, params, image, signal);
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
    if (this.resolver?.(meta) || (listing && findLook(listing.looks, params))) {
      return { kind: 'ready', label, showing: this.isShowingLook(meta.panoId) };
    }
    return {
      kind: 'missing',
      label,
      canGenerate: this.online,
      reason: this.online ? undefined : 'Start the backend to make new looks.',
    };
  }

  render(): void {
    this.view.render({
      vibe: this.vibe,
      status: this.status(),
      online: this.online,
      showLook: this.showLook,
    });
  }

  private readPref(): Partial<Vibe> {
    try {
      const raw = (this.d.store === undefined ? localStorage : this.d.store)?.getItem(PREF_KEY);
      return raw ? (JSON.parse(raw) as Partial<Vibe>) : {};
    } catch {
      return {};
    }
  }

  private writePref(): void {
    try {
      (this.d.store === undefined ? localStorage : this.d.store)?.setItem(
        PREF_KEY,
        JSON.stringify(this.vibe),
      );
    } catch {
      // private mode: not remembered
    }
  }
}
