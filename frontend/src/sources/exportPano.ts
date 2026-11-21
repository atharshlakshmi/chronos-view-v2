import type { PanoMetadata } from '../core/types';
import { LOCAL_PANO_ROUTE, type StoredMeta } from './LocalPanoSource';

export interface ExportResult {
  mode: 'disk' | 'download';
  location: string;
}

export function toStoredMeta(meta: PanoMetadata, now = new Date()): StoredMeta {
  return { ...meta, origin: meta.source, exportedAt: now.toISOString() };
}

/**
 * Save equirect.jpg + meta.json to data/panos/<id>/ through the dev plugin. Without the dev
 * server (e.g. a static build) the two files are downloaded instead.
 */
export async function exportPano(
  meta: PanoMetadata,
  jpeg: Blob,
  fetchImpl: typeof fetch = (...a) => fetch(...a),
): Promise<ExportResult> {
  const stored = toStoredMeta(meta);
  const base = `${LOCAL_PANO_ROUTE}/${encodeURIComponent(meta.panoId)}`;
  try {
    // Image first: the list only shows panos whose meta.json exists, so a failed
    // image write never leaves a broken entry behind.
    const img = await fetchImpl(`${base}/equirect.jpg`, { method: 'PUT', body: jpeg });
    if (img.ok) {
      const res = await fetchImpl(`${base}/meta.json`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(stored),
      });
      if (res.ok) return { mode: 'disk', location: `data/panos/${meta.panoId}/` };
    }
  } catch {
    // fall through to download
  }
  download(jpeg, `${meta.panoId}_equirect.jpg`);
  download(
    new Blob([JSON.stringify(stored, null, 2)], { type: 'application/json' }),
    `${meta.panoId}_meta.json`,
  );
  return { mode: 'download', location: 'your downloads folder' };
}

function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
