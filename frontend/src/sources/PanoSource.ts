import type { HistoricalCapture, PanoLink, PanoMetadata, PanoRef, SourceName } from '../core/types';

export interface EquirectOptions {
  size?: 'preview' | 'full';
  signal?: AbortSignal;
  /** Downscale on decode so the texture fits the GPU (and memory). */
  maxWidth?: number;
}

export interface SourceAvailability {
  ok: boolean;
  reason?: string;
}

/** Add an image source by implementing this; the viewer never special-cases sources. */
export interface PanoSource {
  readonly name: SourceName;
  readonly label: string;
  /** False when 'preview' and 'full' are the same image (skip the second load). */
  readonly hasPreview: boolean;
  availability(): Promise<SourceAvailability>;
  findNearest(
    lat: number,
    lng: number,
    radiusM?: number,
    signal?: AbortSignal,
  ): Promise<PanoRef | null>;
  /** Should be fast (it gates the first image); `links` may be empty until getLinks resolves. */
  getMetadata(panoId: string, signal?: AbortSignal): Promise<PanoMetadata>;
  /** Navigation links; may need a neighbourhood query, so callers run it in the background. */
  getLinks(panoId: string, signal?: AbortSignal): Promise<PanoLink[]>;
  /** Original encoded bytes (used for export, so nothing is re-encoded). */
  getEquirectBlob(panoId: string, opts?: EquirectOptions): Promise<Blob>;
  getEquirect(panoId: string, opts?: EquirectOptions): Promise<ImageBitmap>;
  /** Captures of the same spot from other years (closest per year, including this pano). */
  getHistory?(panoId: string, signal?: AbortSignal): Promise<HistoricalCapture[]>;
}
