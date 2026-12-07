import type { BackendClient } from '../backend/client';
import { haversineM } from '../core/geo';
import { isAbortError } from '../core/http';
import { Lru } from '../core/lru';
import type { PanoMetadata } from '../core/types';
import { placeOf } from '../looks/params';

/**
 * The street under the rider (12-01): nadir.png per pano, made by the backend from the
 * neighbouring panoramas' photos (api/neighbours.py clean_nadir, pipeline/nadir.py) and
 * laid over the photo by the viewer (viewer.setNadir), so the person who took the photos
 * is gone when you look down. Loaded from the dev store first (works offline), then the
 * backend; asked for once the pano has depth. Fails soft: without a patch the viewer
 * blurs the bottom of the pano as before.
 */

/** First row of the patch as a fraction of the pano's height (backend nadir.V0). */
export const NADIR_V0 = 0.55;
/**
 * Backend nadir.NADIR_VERSION: an older stored patch is ignored (the dev store serves any
 * file), so the backend remakes it.
 */
export const NADIR_VERSION = 'nadir-v4';
/** Neighbours this close can see the ground under the rider (backend MAX_NADIR_M). */
const NEAR_M = 12;
const LOCAL_ROUTE = '/__chronos/panos';

export interface NadirDeps {
  backend: () => BackendClient | null;
  fetchImpl?: typeof fetch;
}

export class NadirPatches {
  /** PNG bytes per pano (null = none yet); the viewer closes the bitmaps it is given. */
  private readonly blobs = new Lru<string, Promise<Blob | null>>(16);
  private readonly making = new Set<string>();
  private readonly refused = new Set<string>();
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly d: NadirDeps) {
    this.fetchImpl = d.fetchImpl ?? ((...a) => fetch(...a));
  }

  /** The pano's patch as a new bitmap, or null if there is none. Never throws. */
  async get(panoId: string): Promise<ImageBitmap | null> {
    let blob = this.blobs.get(panoId);
    if (!blob) {
      blob = this.load(panoId);
      this.blobs.set(panoId, blob);
    }
    const b = await blob;
    if (!b || typeof createImageBitmap !== 'function') return null;
    try {
      return await createImageBitmap(b, { premultiplyAlpha: 'none' });
    } catch {
      return null;
    }
  }

  /**
   * Make the patch if the pano has none (the backend needs its depth; neighbours without
   * depth are skipped there). Resolves with the patch, or null. Never throws.
   */
  async ensure(meta: PanoMetadata, nearby: PanoMetadata[]): Promise<ImageBitmap | null> {
    const have = await this.get(meta.panoId);
    if (have) return have;
    const backend = this.d.backend();
    if (!backend || this.making.has(meta.panoId) || this.refused.has(meta.panoId)) return null;
    this.making.add(meta.panoId);
    try {
      // Same capture run only: another day brings other parked cars, light and shadows,
      // which the patch pasted in (12-05).
      const near = nearby
        .filter(
          (m) =>
            m.panoId !== meta.panoId &&
            haversineM(meta, m) <= NEAR_M &&
            (!meta.sequenceId || m.sequenceId === meta.sequenceId),
        )
        .map((m) => placeOf(m));
      await backend.cleanNadir(placeOf(meta), near);
      this.blobs.delete(meta.panoId);
      const made = await this.get(meta.panoId);
      // Done but no patch: rejected as worse than the blur (not asked again this visit).
      if (!made) this.refused.add(meta.panoId);
      return made;
    } catch (err) {
      // 409: no depth yet (asked again on a later visit); anything else: give up quietly.
      if ((err as { status?: number }).status !== 409) this.refused.add(meta.panoId);
      if (!isAbortError(err)) console.debug('[nadir]', err);
      return null;
    } finally {
      this.making.delete(meta.panoId);
    }
  }

  private async load(panoId: string): Promise<Blob | null> {
    const id = encodeURIComponent(panoId);
    try {
      const info = await this.fetchImpl(`${LOCAL_ROUTE}/${id}/nadir.json?optional`);
      const stored =
        info.status === 200 ? ((await info.json()) as { version?: string; rejected?: string }) : null;
      // A rejected patch (worse than the blur, Stage 4b C) has no png: the viewer blurs.
      if (stored?.version === NADIR_VERSION && stored.rejected) return null;
      const current = stored?.version === NADIR_VERSION;
      const res = current ? await this.fetchImpl(`${LOCAL_ROUTE}/${id}/nadir.png?optional`) : null;
      if (res?.status === 200 && (res.headers.get('content-type') ?? '').includes('png')) {
        return await res.blob();
      }
    } catch {
      // no dev store (production build): the backend below
    }
    try {
      const bytes = await this.d.backend()?.optionalBytes(`/panos/${id}/nadir.png`);
      return bytes ? new Blob([bytes], { type: 'image/png' }) : null;
    } catch {
      return null;
    }
  }
}
