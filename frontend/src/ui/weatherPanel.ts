export interface TimeOption {
  hours: number;
  label: string;
}

export interface HistoricalView {
  status: 'loading' | 'ready' | 'unavailable';
  summary: string;
  rows: [string, string][];
  timeNote: string;
  timeOptions: TimeOption[];
  timeSelected: number;
  sunMarker: boolean;
}

export interface WeatherPanelHandlers {
  onOpen: (open: boolean) => void;
  onSunMarker: (on: boolean) => void;
  onTimeChoice: (hours: number) => void;
}

/** "Weather & sun" panel: the weather and sun when the photo was taken (read-only). */
export class WeatherPanel {
  private readonly el: HTMLElement;
  private readonly body: HTMLElement;
  private readonly toggle: HTMLButtonElement;
  private readonly timeSelect: HTMLSelectElement;

  constructor(container: HTMLElement, h: WeatherPanelHandlers) {
    this.el = document.createElement('aside');
    this.el.className = 'wx';
    this.el.innerHTML = `
      <button type="button" class="wx__toggle" aria-expanded="true">Weather &amp; sun at capture</button>
      <div class="wx__body">
        <div class="wx__summary"></div>
        <dl class="wx__rows"></dl>
        <label class="wx__time">Capture time
          <select></select>
        </label>
        <div class="wx__note"></div>
        <div class="wx__checks">
          <label><input type="checkbox" data-marker /> Sun marker</label>
        </div>
        <div class="wx__credit">Weather: <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com</a> (ERA5, CC BY 4.0) · Sun: suncalc</div>
      </div>`;
    // Using the panel must not drag the panorama or trigger viewer keys.
    for (const ev of ['pointerdown', 'wheel', 'keydown'] as const) {
      this.el.addEventListener(ev, (e) => e.stopPropagation());
    }
    container.appendChild(this.el);
    this.body = this.el.querySelector('.wx__body')!;
    this.toggle = this.el.querySelector('.wx__toggle')!;
    this.timeSelect = this.el.querySelector('.wx__time select')!;

    this.toggle.addEventListener('click', () => {
      const open = this.body.hidden === true;
      this.setOpen(open);
      h.onOpen(open);
    });
    this.el
      .querySelector<HTMLInputElement>('[data-marker]')!
      .addEventListener('change', (e) => h.onSunMarker((e.target as HTMLInputElement).checked));
    this.timeSelect.addEventListener('change', () => h.onTimeChoice(Number(this.timeSelect.value)));
  }

  setOpen(open: boolean): void {
    this.body.hidden = !open;
    this.toggle.setAttribute('aria-expanded', String(open));
  }

  show(v: HistoricalView): void {
    const summary = this.el.querySelector<HTMLElement>('.wx__summary')!;
    summary.textContent = v.summary;
    summary.dataset.status = v.status;
    const dl = this.el.querySelector('.wx__rows')!;
    dl.replaceChildren();
    for (const [k, val] of v.rows) {
      const dt = document.createElement('dt');
      dt.textContent = k;
      const dd = document.createElement('dd');
      dd.textContent = val;
      dl.append(dt, dd);
    }
    this.timeSelect.replaceChildren(
      ...v.timeOptions.map((o) => {
        const opt = document.createElement('option');
        opt.value = String(o.hours);
        opt.textContent = o.label;
        opt.selected = o.hours === v.timeSelected;
        return opt;
      }),
    );
    this.timeSelect.disabled = v.timeOptions.length < 2;
    this.el.querySelector('.wx__note')!.textContent = v.timeNote;
    this.el.querySelector<HTMLInputElement>('[data-marker]')!.checked = v.sunMarker;
  }
}
