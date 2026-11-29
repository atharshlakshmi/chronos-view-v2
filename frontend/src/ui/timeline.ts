import type { HistoricalCapture } from '../core/types';

export type CompareMode = 'blend' | 'wipe';

export interface TimelineHandlers {
  onSwitchYear: (c: HistoricalCapture) => void;
  onCompareToggle: (on: boolean) => void;
  onCompareYear: (c: HistoricalCapture) => void;
  /** Blend mix (blend mode) or split position (wipe mode), 0..1. */
  onSlider: (v: number) => void;
  onMode: (m: CompareMode) => void;
  onNudge: (deltaDeg: number) => void;
}

export interface CompareView {
  current: HistoricalCapture;
  target: HistoricalCapture;
  mode: CompareMode;
  value: number;
  note: string;
}

function chipTitle(c: HistoricalCapture): string {
  const date = c.capturedAt.slice(0, 10);
  const dist = c.isCurrent ? 'this pano' : `${Math.round(c.distanceM)} m away`;
  return `${date} · ${c.creator ?? 'unknown'} · ${dist}`;
}

/**
 * Year chips + Compare as one quiet row in the capture card (`yearsHost`); the compare
 * controls (slider, blend/wipe, nudge note) appear at the bottom of the viewer only while
 * comparing. With a single capture the row is hidden.
 */
export class Timeline {
  private readonly el: HTMLElement;
  private readonly row: HTMLElement;
  private readonly years: HTMLElement;
  private readonly compareBtn: HTMLButtonElement;
  private readonly panel: HTMLElement;
  private readonly slider: HTMLInputElement;
  private readonly labelA: HTMLElement;
  private readonly labelB: HTMLElement;
  private readonly note: HTMLElement;
  private captures: HistoricalCapture[] = [];
  private currentId: string | null = null;
  private compare: CompareView | null = null;

  constructor(
    container: HTMLElement,
    yearsHost: HTMLElement,
    private readonly h: TimelineHandlers,
  ) {
    this.row = document.createElement('div');
    this.row.className = 'years-row';
    this.row.hidden = true;
    this.row.innerHTML = `
      <div class="timeline__years" role="group" aria-label="Capture years"></div>
      <button type="button" class="timeline__compare-btn" aria-pressed="false"
        title="Show two years at once (Esc to stop)">Compare</button>`;
    yearsHost.appendChild(this.row);
    this.el = document.createElement('div');
    this.el.className = 'timeline';
    this.el.hidden = true;
    this.el.innerHTML = `
      <div class="timeline__compare">
        <span class="timeline__a"></span>
        <input type="range" min="0" max="1000" value="500" aria-label="Blend between years" />
        <span class="timeline__b"></span>
        <span class="timeline__modes" role="group" aria-label="Compare mode">
          <button type="button" data-mode="blend">Blend</button>
          <button type="button" data-mode="wipe">Wipe</button>
        </span>
        <span class="timeline__note"></span>
        <button type="button" class="timeline__close" aria-label="Stop comparing (Esc)" title="Stop comparing (Esc)">×</button>
      </div>`;
    // Interacting with the timeline must not drag the panorama.
    this.el.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.el.addEventListener('wheel', (e) => e.stopPropagation());
    container.appendChild(this.el);
    this.years = this.row.querySelector('.timeline__years')!;
    this.compareBtn = this.row.querySelector('.timeline__compare-btn')!;
    this.panel = this.el.querySelector('.timeline__compare')!;
    this.slider = this.el.querySelector('input')!;
    this.labelA = this.el.querySelector('.timeline__a')!;
    this.labelB = this.el.querySelector('.timeline__b')!;
    this.note = this.el.querySelector('.timeline__note')!;

    this.compareBtn.addEventListener('click', () => h.onCompareToggle(!this.compare));
    this.el
      .querySelector('.timeline__close')!
      .addEventListener('click', () => h.onCompareToggle(false));
    this.slider.addEventListener('input', () => h.onSlider(Number(this.slider.value) / 1000));
    for (const b of this.el.querySelectorAll<HTMLButtonElement>('[data-mode]')) {
      b.addEventListener('click', () => h.onMode(b.dataset.mode as CompareMode));
    }
    window.addEventListener('keydown', (e) => this.onKey(e));
  }

  setLoading(): void {
    this.captures = [];
    this.row.hidden = true;
  }

  setCaptures(captures: HistoricalCapture[], currentId: string): void {
    this.captures = captures;
    this.currentId = currentId;
    this.render();
  }

  setCurrent(currentId: string): void {
    this.currentId = currentId;
    this.render();
  }

  setCompare(view: CompareView | null): void {
    this.compare = view;
    this.render();
  }

  private render(): void {
    const multi = this.captures.length > 1;
    this.compareBtn.disabled = !multi;
    this.compareBtn.setAttribute('aria-pressed', String(!!this.compare));
    this.compareBtn.classList.toggle('active', !!this.compare);
    this.years.replaceChildren();
    // One capture only: nothing to choose, so nothing shown.
    this.row.hidden = !multi;
    for (const c of multi ? this.captures : []) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'year-chip';
      b.textContent = String(c.year);
      b.title = chipTitle(c);
      const isCurrent = c.panoId === this.currentId;
      const isTarget = this.compare?.target.panoId === c.panoId;
      b.classList.toggle('year-chip--current', isCurrent);
      b.classList.toggle('year-chip--target', isTarget);
      b.setAttribute('aria-pressed', String(isCurrent));
      b.disabled = isCurrent && !!this.compare;
      b.addEventListener('click', () => {
        if (this.compare) this.h.onCompareYear(c);
        else if (!isCurrent) this.h.onSwitchYear(c);
      });
      this.years.append(b);
    }
    this.panel.hidden = !this.compare;
    this.el.hidden = !this.compare;
    if (this.compare) {
      const { current, target, mode, value, note } = this.compare;
      this.labelA.textContent = String(current.year);
      this.labelB.textContent = String(target.year);
      this.slider.value = String(Math.round(value * 1000));
      this.slider.setAttribute(
        'aria-label',
        mode === 'blend' ? 'Blend between years' : 'Wipe position',
      );
      this.note.textContent = note;
      for (const b of this.el.querySelectorAll<HTMLButtonElement>('[data-mode]')) {
        b.classList.toggle('active', b.dataset.mode === mode);
        b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
      }
    }
  }

  private onKey(e: KeyboardEvent): void {
    const t = e.target as HTMLElement | null;
    if (
      t &&
      (t.tagName === 'SELECT' ||
        (t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'range'))
    )
      return;
    if (this.captures.length < 2) return;
    if (e.key === 'Escape' && this.compare) {
      this.h.onCompareToggle(false);
    } else if (e.key === '[' || e.key === ']') {
      const step = e.key === ']' ? 1 : -1;
      const ref = this.compare ? this.compare.target.panoId : this.currentId;
      const i = this.captures.findIndex((c) => c.panoId === ref);
      let j = i + step;
      if (this.compare && this.captures[j]?.panoId === this.currentId) j += step;
      const next = this.captures[j];
      if (!next) return;
      if (this.compare) this.h.onCompareYear(next);
      else this.h.onSwitchYear(next);
    } else if ((e.key === ',' || e.key === '.') && this.compare) {
      this.h.onNudge(e.key === '.' ? 0.5 : -0.5);
    } else {
      return;
    }
    e.preventDefault();
  }
}
