/**
 * Stage 2 controller: capture years at the current spot, switching years, and comparing two
 * years (blend or wipe) with yaw alignment beyond SfM.
 *
 * A "spot" is anchored at the pano you walked or teleported to; switching years keeps the
 * spot (the timeline stays put), walking away starts a new one. Yaw corrections are stored
 * per sequence, because SfM heading error is shared within a reconstruction, so a corrected
 * year stays aligned while you walk along it.
 */
import {
  estimateYawOffset,
  luminanceFromBlob,
  type AlignResult,
  type EquirectPixels,
} from './core/align';
import { haversineM } from './core/geo';
import { isAbortError } from './core/http';
import { Lru } from './core/lru';
import type { HistoricalCapture, PanoMetadata } from './core/types';
import type { MapView } from './map/MapView';
import type { PanoSource } from './sources/PanoSource';
import type { InfoPanel } from './ui/infoPanel';
import type { CompareMode, Timeline } from './ui/timeline';
import type { WipeHandle } from './ui/wipeHandle';
import { correctedPanoRotation } from './viewer/viewMath';
import type { PanoViewer } from './viewer/PanoViewer';

export interface TimeTravelDeps {
  viewer: PanoViewer;
  info: InfoPanel;
  timeline: Timeline;
  wipe: WipeHandle;
  map: MapView;
  source: () => PanoSource;
  /** The pano currently shown (slot A). */
  current: () => PanoMetadata | null;
  /** Load a pano as a year switch (keeps the spot). */
  switchTo: (panoId: string) => Promise<void>;
  /** Re-render the footer credits (both panos while comparing). */
  onCompareChanged: (compare: PanoMetadata | null) => void;
  onError: (err: unknown) => void;
}

interface Spot {
  anchor: PanoMetadata;
  captures: HistoricalCapture[];
}

interface CompareState {
  target: HistoricalCapture;
  meta: PanoMetadata | null;
  mode: CompareMode;
  value: number;
  ctl: AbortController;
}

const FULL_RES_DELAY_MS = 250;

export class TimeTravel {
  private spot: Spot | null = null;
  private spotCtl: AbortController | null = null;
  private readonly corrections = new Map<string, number>();
  private readonly aligned = new Map<string, AlignResult>();
  private readonly pixels = new Lru<string, Promise<EquirectPixels>>(8);
  private compare: CompareState | null = null;
  private mode: CompareMode = 'blend';

  constructor(private readonly d: TimeTravelDeps) {}

  /** Yaw correction to apply when showing this pano (0 if never aligned). */
  yawOffsetFor(meta: Pick<PanoMetadata, 'panoId' | 'sequenceId'>): number {
    return this.corrections.get(meta.sequenceId ?? meta.panoId) ?? 0;
  }

  /** The user is leaving this pano (walk/teleport): stop comparing. */
  onLeave(): void {
    this.exitCompare();
  }

  /** A pano has fully arrived. Year switches keep the spot; anything else starts a new one. */
  async onArrive(meta: PanoMetadata, kind: 'year' | 'other'): Promise<void> {
    if (kind === 'year' && this.spot?.captures.some((c) => c.panoId === meta.panoId)) {
      this.d.timeline.setCurrent(meta.panoId);
      this.d.map.setSpotCaptures(this.spot.captures, meta.panoId);
      return;
    }
    this.exitCompare();
    this.spotCtl?.abort();
    const ctl = new AbortController();
    this.spotCtl = ctl;
    this.spot = null;
    this.aligned.clear();
    this.d.timeline.setLoading();
    try {
      const source = this.d.source();
      const captures = (await source.getHistory?.(meta.panoId, ctl.signal)) ?? [];
      if (ctl.signal.aborted) return;
      const list = captures.length ? captures : [selfCapture(meta)];
      this.spot = { anchor: meta, captures: list };
      this.d.timeline.setCaptures(list, meta.panoId);
      this.d.map.setSpotCaptures(list, meta.panoId);
    } catch (err) {
      if (!isAbortError(err) && !ctl.signal.aborted) this.d.onError(err);
    }
  }

  async switchYear(c: HistoricalCapture): Promise<void> {
    this.exitCompare();
    await this.ensureAligned(c).catch((err: unknown) => this.d.onError(err));
    await this.d.switchTo(c.panoId);
  }

  async toggleCompare(on: boolean): Promise<void> {
    if (!on) return this.exitCompare();
    const spot = this.spot;
    const cur = this.d.current();
    if (!spot || !cur) return;
    // Default target: the year furthest from the current one (most change to see).
    const curYear = new Date(cur.capturedAt).getUTCFullYear();
    const target = [...spot.captures]
      .filter((c) => c.panoId !== cur.panoId)
      .sort((a, b) => Math.abs(b.year - curYear) - Math.abs(a.year - curYear))[0];
    if (target) await this.compareWith(target);
  }

  async compareWith(target: HistoricalCapture): Promise<void> {
    const cur = this.d.current();
    if (!cur || target.panoId === cur.panoId) return;
    this.compare?.ctl.abort();
    const ctl = new AbortController();
    const value = this.compare?.value ?? 0.5;
    this.compare = { target, meta: null, mode: this.mode, value, ctl };
    this.render();
    const { signal } = ctl;
    const source = this.d.source();
    try {
      await this.ensureAligned(target);
      const meta = await source.getMetadata(target.panoId, signal);
      const size = source.hasPreview ? 'preview' : 'full';
      const maxWidth = this.d.viewer.maxTextureWidth;
      const bmp = await source.getEquirect(target.panoId, { size, signal, maxWidth });
      if (signal.aborted || this.compare?.ctl !== ctl) return bmp.close();
      this.compare.meta = meta;
      this.d.viewer.setCompare(target.panoId, bmp, {
        ...meta,
        yawOffsetDeg: this.yawOffsetFor(meta),
      });
      this.applyMode();
      this.d.info.showCompare(meta, haversineM(cur, meta));
      this.d.onCompareChanged(meta);
      this.render();
      if (source.hasPreview) {
        await new Promise((r) => setTimeout(r, FULL_RES_DELAY_MS));
        if (signal.aborted) return;
        const full = await source.getEquirect(target.panoId, { size: 'full', signal, maxWidth });
        if (signal.aborted) return full.close();
        this.d.viewer.updateTexture(target.panoId, full);
      }
    } catch (err) {
      if (!isAbortError(err) && !signal.aborted) this.d.onError(err);
    }
  }

  exitCompare(): void {
    if (!this.compare) return;
    this.compare.ctl.abort();
    this.compare = null;
    this.d.viewer.clearCompare();
    this.d.wipe.show(false);
    this.d.info.showCompare(null);
    this.d.onCompareChanged(null);
    this.render();
  }

  setSlider(v: number): void {
    if (!this.compare) return;
    this.compare.value = v;
    this.applyMode();
    this.render();
  }

  setMode(mode: CompareMode): void {
    this.mode = mode;
    if (!this.compare) return;
    this.compare.mode = mode;
    this.applyMode();
    this.render();
  }

  /** Manual alignment fix while comparing (`,` / `.`). */
  nudge(deltaDeg: number): void {
    const c = this.compare;
    if (!c?.meta) return;
    const key = c.meta.sequenceId ?? c.meta.panoId;
    const next = (this.corrections.get(key) ?? 0) + deltaDeg;
    this.corrections.set(key, next);
    this.d.viewer.setYawOffset(c.meta.panoId, next);
    this.render();
  }

  private applyMode(): void {
    const c = this.compare;
    if (!c) return;
    const wipe = c.mode === 'wipe';
    this.d.viewer.setWipe(wipe ? c.value : null);
    this.d.viewer.setCompareMix(c.value);
    this.d.wipe.set(c.value);
    this.d.wipe.show(wipe && !!c.meta);
  }

  private render(): void {
    const c = this.compare;
    const cur = this.d.current();
    const current = this.spot?.captures.find((x) => x.panoId === cur?.panoId);
    if (!c || !current) return this.d.timeline.setCompare(null);
    const parts: string[] = [];
    if (!c.meta) parts.push('loading…');
    else {
      if (cur) parts.push(`${haversineM(cur, c.meta).toFixed(0)} m apart`);
      const off = this.yawOffsetFor(c.meta) - (cur ? this.yawOffsetFor(cur) : 0);
      const r = this.aligned.get(c.target.panoId);
      parts.push(
        r?.applied || Math.abs(off) > 0.05
          ? `aligned ${off >= 0 ? '+' : ''}${off.toFixed(1)}°`
          : 'aligned by SfM',
      );
      parts.push('nudge with , and .');
    }
    this.d.timeline.setCompare({
      current,
      target: c.target,
      mode: c.mode,
      value: c.value,
      note: parts.join(' · '),
    });
  }

  /** Estimate (once per spot) the yaw correction of a capture relative to the spot's anchor. */
  private async ensureAligned(c: HistoricalCapture): Promise<void> {
    const spot = this.spot;
    if (!spot || c.panoId === spot.anchor.panoId || this.aligned.has(c.panoId)) return;
    const anchor = spot.anchor;
    // Same reconstruction as the anchor: SfM is already consistent.
    if (c.sequenceId && c.sequenceId === anchor.sequenceId) return;
    const source = this.d.source();
    const [meta, pa, pb] = await Promise.all([
      source.getMetadata(c.panoId),
      this.lum(anchor.panoId),
      this.lum(c.panoId),
    ]);
    const base = this.yawOffsetFor(anchor);
    const rotA = correctedPanoRotation(anchor.heading, anchor.pose?.rotation, base);
    const rotB = correctedPanoRotation(meta.heading, meta.pose?.rotation, 0);
    const r = estimateYawOffset(pa, rotA, pb, rotB);
    this.aligned.set(c.panoId, r);
    console.debug('[align]', c.year, c.panoId, {
      best: +r.bestDeg.toFixed(2),
      applied: r.applied,
      gain: +(r.score - r.scoreAtZero).toFixed(4),
    });
    this.corrections.set(meta.sequenceId ?? meta.panoId, r.applied ? r.offsetDeg : 0);
  }

  private lum(panoId: string): Promise<EquirectPixels> {
    let p = this.pixels.get(panoId);
    if (!p) {
      const source = this.d.source();
      p = source
        .getEquirectBlob(panoId, { size: source.hasPreview ? 'preview' : 'full' })
        .then((b) => luminanceFromBlob(b));
      p.catch(() => this.pixels.delete(panoId));
      this.pixels.set(panoId, p);
    }
    return p;
  }
}

function selfCapture(meta: PanoMetadata): HistoricalCapture {
  return {
    panoId: meta.panoId,
    year: new Date(meta.capturedAt).getUTCFullYear(),
    capturedAt: meta.capturedAt,
    lat: meta.lat,
    lng: meta.lng,
    distanceM: 0,
    sequenceId: meta.sequenceId,
    creator: meta.creator,
    isCurrent: true,
  };
}
