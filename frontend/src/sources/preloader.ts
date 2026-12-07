/**
 * Decoded panoramas you may step to next (Stage 4b D). After every move the app says which
 * panos it wants, most likely first; the preloader decodes them a few at a time and keeps a
 * bounded set. A step takes its bitmap (ownership passes to the caller); anything evicted or
 * no longer wanted is closed, and requests for panos that dropped out are aborted.
 */

export type Decode = (panoId: string, signal: AbortSignal) => Promise<ImageBitmap>;

interface Entry {
  ctl: AbortController;
  /** Null while queued. */
  bitmap: Promise<ImageBitmap | null> | null;
  /** Set once decoded, so eviction can close it synchronously. */
  done: ImageBitmap | null;
}

export interface PreloaderOptions {
  /** Decoded panos kept (~8 MB each at 2048 px). */
  capacity: number;
  /** Decodes in flight at once (small bursts for Mapillary). */
  concurrency: number;
  /** A decoded pano was dropped (the viewer frees a texture it warmed from it). */
  onDrop?: (panoId: string) => void;
}

export class PanoPreloader {
  private readonly entries = new Map<string, Entry>();
  /** Wanted panos, most likely first. */
  private order: string[] = [];
  private decode: Decode | null = null;

  constructor(private readonly o: PreloaderOptions) {}

  /**
   * Keep these panos ready, most likely first (at most `capacity`). Panos not in the list
   * are dropped, except ones already decoded while there is room (a step back finds them).
   */
  want(ids: readonly string[], decode: Decode): void {
    this.decode = decode;
    const unique = [...new Set(ids)].slice(0, this.o.capacity);
    this.order = unique;
    for (const [id, e] of this.entries) {
      if (!unique.includes(id) && !e.done) this.drop(id);
    }
    // Decoded leftovers stay while there's room; the least likely go first.
    const extra = [...this.entries.keys()].filter((id) => !unique.includes(id));
    while (
      this.entries.size + unique.filter((id) => !this.entries.has(id)).length >
      this.o.capacity
    ) {
      const victim = extra.shift();
      if (!victim) break;
      this.drop(victim);
    }
    for (const id of unique) {
      if (!this.entries.has(id))
        this.entries.set(id, { ctl: new AbortController(), bitmap: null, done: null });
    }
    this.pump();
  }

  /** Put one pano at the front (the step after the one in progress). */
  prioritise(id: string, decode: Decode): void {
    this.want([id, ...this.order.filter((x) => x !== id)], decode);
  }

  /** The decoded pano, if it's ready now (still owned by the preloader). */
  ready(id: string): ImageBitmap | null {
    return this.entries.get(id)?.done ?? null;
  }

  /** Hand a pano over (decoded or in flight); the caller then owns and closes it. */
  take(id: string): Promise<ImageBitmap | null> | null {
    const e = this.entries.get(id);
    if (!e) return null;
    this.entries.delete(id);
    this.order = this.order.filter((x) => x !== id);
    if (!e.bitmap) {
      e.ctl.abort();
      this.pump();
      return null;
    }
    this.pump();
    return e.bitmap;
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  get size(): number {
    return this.entries.size;
  }

  clear(): void {
    for (const id of [...this.entries.keys()]) this.drop(id);
    this.order = [];
  }

  private drop(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    this.entries.delete(id);
    e.ctl.abort();
    if (e.done) {
      e.done.close();
      this.o.onDrop?.(id);
    } else void e.bitmap?.then((b) => b?.close());
  }

  private inFlight(): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.bitmap && !e.done) n++;
    return n;
  }

  private pump(): void {
    const decode = this.decode;
    if (!decode) return;
    for (const id of this.order) {
      if (this.inFlight() >= this.o.concurrency) return;
      const e = this.entries.get(id);
      if (!e || e.bitmap) continue;
      e.bitmap = decode(id, e.ctl.signal).then(
        (b) => {
          // Dropped or taken meanwhile: a dropped entry's bitmap is closed by drop().
          if (this.entries.get(id) === e) e.done = b;
          this.pump();
          return b;
        },
        () => {
          if (this.entries.get(id) === e) this.entries.delete(id);
          this.pump();
          return null;
        },
      );
    }
  }
}
