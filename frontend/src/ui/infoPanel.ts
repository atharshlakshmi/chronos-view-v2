import type { PanoMetadata } from '../core/types';

export type LoadStage = 'loading' | 'preview' | 'full' | 'error';

const STAGE_LABEL: Record<LoadStage, string> = {
  loading: 'Loading…',
  preview: 'Preview, sharpening…',
  full: 'Full resolution',
  error: 'Failed to load',
};

function formatCaptured(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'unknown';
  // Shown as UTC: Mapillary timestamps are sometimes local time labelled UTC (Stage 3 corrects).
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} UTC`;
}

/** Overlay with the current pano's details. */
export class InfoPanel {
  private readonly el: HTMLElement;
  private depth: { text: string; kind: 'ok' | 'busy' | 'off' } | null = null;

  constructor(container: HTMLElement) {
    this.el = document.createElement('aside');
    this.el.className = 'info-panel';
    this.el.hidden = true;
    container.appendChild(this.el);
  }

  show(meta: PanoMetadata, stage: LoadStage): void {
    this.el.hidden = false;
    const rows: [string, string][] = [
      ['Captured', formatCaptured(meta.capturedAt)],
      ['Heading', `${meta.heading.toFixed(1)}°`],
      ['Creator', meta.creator ?? 'unknown'],
      ['Source', meta.source === 'local' ? 'Local (data/panos)' : 'Mapillary'],
      ['Size', meta.width && meta.height ? `${meta.width}×${meta.height}` : '–'],
      ['Pano ID', meta.panoId],
    ];
    this.el.replaceChildren();
    const h = document.createElement('div');
    h.className = `info-panel__stage info-panel__stage--${stage}`;
    h.textContent = STAGE_LABEL[stage];
    const dl = document.createElement('dl');
    for (const [k, v] of rows) {
      const dt = document.createElement('dt');
      dt.textContent = k;
      const dd = document.createElement('dd');
      dd.textContent = v;
      dl.append(dt, dd);
    }
    this.el.append(h, dl);
    if (this.depth) this.setDepth(this.depth.text, this.depth.kind);
    if (meta.sourceUrl) {
      const a = document.createElement('a');
      a.href = meta.sourceUrl;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = 'Open on Mapillary ↗';
      this.el.append(a);
    }
  }

  /** Depth status line (Stage 4), e.g. "ready", "computing 40%", "unavailable: backend offline". */
  setDepth(text: string, kind: 'ok' | 'busy' | 'off'): void {
    this.depth = { text, kind };
    let line = this.el.querySelector<HTMLElement>('.info-panel__depth');
    if (!line) {
      line = document.createElement('div');
      line.className = 'info-panel__depth';
      this.el.querySelector('.info-panel__stage')?.after(line);
    }
    line.dataset.kind = kind;
    line.textContent = `Depth: ${text}`;
  }

  /** While comparing years, show the second capture's date and creator too. */
  showCompare(meta: PanoMetadata | null, distanceM?: number): void {
    this.el.querySelector('.info-panel__compare')?.remove();
    if (!meta) return;
    const box = document.createElement('dl');
    box.className = 'info-panel__compare';
    const rows: [string, string][] = [
      ['Compare', formatCaptured(meta.capturedAt)],
      ['Creator', meta.creator ?? 'unknown'],
      ['Apart', distanceM === undefined ? '–' : `${distanceM.toFixed(1)} m`],
    ];
    for (const [k, v] of rows) {
      const dt = document.createElement('dt');
      dt.textContent = k;
      const dd = document.createElement('dd');
      dd.textContent = v;
      box.append(dt, dd);
    }
    this.el.append(box);
  }

  setStage(stage: LoadStage): void {
    const s = this.el.querySelector('.info-panel__stage');
    if (s) {
      s.className = `info-panel__stage info-panel__stage--${stage}`;
      s.textContent = STAGE_LABEL[stage];
    }
  }
}
