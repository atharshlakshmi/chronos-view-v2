import type { PanoMetadata } from '../core/types';
import { renderRows, type CapturePanel } from './capturePanel';

function formatRecorded(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'unknown';
  // As stored (sometimes local time labelled UTC); the weather section shows the corrected time.
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} UTC`;
}

/** Facts about the photo on screen, in the capture card's "Photo" section. */
export class InfoPanel {
  private readonly rows: HTMLElement;
  private readonly depthLine: HTMLElement;
  private readonly compareBox: HTMLElement;
  private readonly link: HTMLAnchorElement;

  constructor(private readonly card: CapturePanel) {
    const body = card.photoBody;
    this.depthLine = document.createElement('div');
    this.depthLine.className = 'depth-line';
    this.rows = document.createElement('div');
    this.compareBox = document.createElement('div');
    this.compareBox.className = 'compare-box';
    this.link = document.createElement('a');
    this.link.className = 'source-link';
    this.link.target = '_blank';
    this.link.rel = 'noopener';
    this.link.hidden = true;
    body.append(this.rows, this.depthLine, this.compareBox, this.link);
  }

  show(meta: PanoMetadata): void {
    this.rows.replaceChildren(
      renderRows([
        ['Creator', meta.creator ?? 'unknown'],
        ['Recorded', formatRecorded(meta.capturedAt)],
        ['Heading', `${meta.heading.toFixed(1)}°`],
        ['Source', meta.source === 'local' ? 'Local (data/panos)' : 'Mapillary'],
        ['Size', meta.width && meta.height ? `${meta.width}×${meta.height}` : '–'],
        ['Pano ID', meta.panoId],
      ]),
    );
    this.link.hidden = !meta.sourceUrl;
    if (meta.sourceUrl) {
      this.link.href = meta.sourceUrl;
      this.link.textContent = 'Open on Mapillary ↗';
    }
  }

  /** Depth status (Stage 4), e.g. "ready", "computing 40%". */
  setDepth(text: string, kind: 'ok' | 'busy' | 'off'): void {
    this.depthLine.dataset.kind = kind;
    this.depthLine.textContent = `Depth: ${text}`;
  }

  /** While comparing years, show the second capture too. */
  showCompare(meta: PanoMetadata | null, distanceM?: number): void {
    this.compareBox.replaceChildren();
    if (!meta) {
      this.card.setCompare(null);
      return;
    }
    const year = meta.capturedAt.slice(0, 4);
    const apart = distanceM === undefined ? '' : ` · ${distanceM.toFixed(0)} m apart`;
    this.card.setCompare(`Comparing with ${year}${apart}`);
    this.compareBox.append(
      renderRows(
        [
          ['Compare', formatRecorded(meta.capturedAt)],
          ['Creator', meta.creator ?? 'unknown'],
        ],
        'rows rows--compare',
      ),
    );
  }
}
