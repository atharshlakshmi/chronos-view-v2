import type { CreativeLook, CreativeWeather } from '../weather/effects';

export type WeatherMode = 'historical' | 'creative';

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
  weatherEffects: boolean;
  sunMarker: boolean;
}

export interface CreativeView {
  weather: CreativeWeather;
  look: CreativeLook;
  minutes: number;
  clock: string;
  sunText: string;
  sunMarker: boolean;
}

export interface WeatherPanelHandlers {
  onMode: (m: WeatherMode) => void;
  onOpen: (open: boolean) => void;
  onHistoricalToggle: (what: 'weather' | 'marker', on: boolean) => void;
  onTimeChoice: (hours: number) => void;
  onCreativeWeather: (w: CreativeWeather) => void;
  onCreativeLook: (l: Exclude<CreativeLook, 'auto'>) => void;
  onMinutes: (m: number) => void;
  onCreativeMarker: (on: boolean) => void;
}

const WEATHER_PRESETS: [CreativeWeather, string][] = [
  ['clear', 'Clear'],
  ['rain', 'Rain'],
  ['fog', 'Fog'],
  ['snow', 'Snow'],
];
const LOOK_PRESETS: [Exclude<CreativeLook, 'auto'>, string][] = [
  ['golden', 'Golden hour'],
  ['twilight', 'Twilight'],
  ['night', 'Night'],
];

/** "Weather & sun" panel: Historical (what was, read-only) and Creative (what if) tabs. */
export class WeatherPanel {
  private readonly el: HTMLElement;
  private readonly body: HTMLElement;
  private readonly toggle: HTMLButtonElement;
  private readonly hist: HTMLElement;
  private readonly creative: HTMLElement;
  private readonly slider: HTMLInputElement;
  private readonly timeSelect: HTMLSelectElement;

  constructor(container: HTMLElement, h: WeatherPanelHandlers) {
    this.el = document.createElement('aside');
    this.el.className = 'wx';
    this.el.innerHTML = `
      <button type="button" class="wx__toggle" aria-expanded="true">Weather &amp; sun</button>
      <div class="wx__body">
        <div class="wx__tabs" role="tablist">
          <button type="button" role="tab" data-mode="historical">Historical</button>
          <button type="button" role="tab" data-mode="creative">Creative</button>
        </div>
        <section class="wx__hist" data-panel="historical">
          <div class="wx__summary"></div>
          <dl class="wx__rows"></dl>
          <label class="wx__time">Capture time
            <select></select>
          </label>
          <div class="wx__note"></div>
          <div class="wx__checks">
            <label><input type="checkbox" data-hist="weather" /> Weather effects</label>
            <label><input type="checkbox" data-hist="marker" /> Sun marker</label>
          </div>
          <div class="wx__credit">Weather: <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com</a> (ERA5, CC BY 4.0) · Sun: suncalc</div>
        </section>
        <section class="wx__creative" data-panel="creative" hidden>
          <div class="wx__presets" role="group" aria-label="Weather"></div>
          <div class="wx__presets" role="group" aria-label="Light"></div>
          <label class="wx__slider">Time of day <span class="wx__clock"></span>
            <input type="range" min="0" max="1435" step="5" aria-label="Time of day" />
          </label>
          <div class="wx__sun"></div>
          <div class="wx__checks">
            <label><input type="checkbox" data-creative="marker" /> Sun marker</label>
          </div>
          <input type="text" class="wx__prompt" disabled
            placeholder="Describe a vibe… (Stage 5: needs the backend)" />
        </section>
      </div>`;
    // Using the panel must not drag the panorama or trigger viewer keys.
    for (const ev of ['pointerdown', 'wheel', 'keydown'] as const) {
      this.el.addEventListener(ev, (e) => e.stopPropagation());
    }
    container.appendChild(this.el);
    this.body = this.el.querySelector('.wx__body')!;
    this.toggle = this.el.querySelector('.wx__toggle')!;
    this.hist = this.el.querySelector('.wx__hist')!;
    this.creative = this.el.querySelector('.wx__creative')!;
    this.slider = this.el.querySelector('.wx__slider input')!;
    this.timeSelect = this.el.querySelector('.wx__time select')!;

    this.toggle.addEventListener('click', () => {
      const open = this.body.hidden === true;
      this.setOpen(open);
      h.onOpen(open);
    });
    for (const b of this.el.querySelectorAll<HTMLButtonElement>('[data-mode]')) {
      b.addEventListener('click', () => h.onMode(b.dataset.mode as WeatherMode));
    }
    for (const c of this.el.querySelectorAll<HTMLInputElement>('[data-hist]')) {
      c.addEventListener('change', () =>
        h.onHistoricalToggle(c.dataset.hist as 'weather' | 'marker', c.checked),
      );
    }
    this.el
      .querySelector<HTMLInputElement>('[data-creative="marker"]')!
      .addEventListener('change', (e) =>
        h.onCreativeMarker((e.target as HTMLInputElement).checked),
      );
    this.timeSelect.addEventListener('change', () => h.onTimeChoice(Number(this.timeSelect.value)));
    this.slider.addEventListener('input', () => h.onMinutes(Number(this.slider.value)));

    const [wxGroup, lookGroup] = this.el.querySelectorAll<HTMLElement>('.wx__presets');
    for (const [id, label] of WEATHER_PRESETS) {
      wxGroup!.append(this.presetButton(label, `w-${id}`, () => h.onCreativeWeather(id)));
    }
    for (const [id, label] of LOOK_PRESETS) {
      lookGroup!.append(this.presetButton(label, `l-${id}`, () => h.onCreativeLook(id)));
    }
  }

  private presetButton(label: string, id: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.dataset.preset = id;
    b.addEventListener('click', onClick);
    return b;
  }

  setOpen(open: boolean): void {
    this.body.hidden = !open;
    this.toggle.setAttribute('aria-expanded', String(open));
  }

  setMode(mode: WeatherMode): void {
    for (const b of this.el.querySelectorAll<HTMLButtonElement>('[data-mode]')) {
      const on = b.dataset.mode === mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    }
    this.hist.hidden = mode !== 'historical';
    this.creative.hidden = mode !== 'creative';
  }

  showHistorical(v: HistoricalView): void {
    const summary = this.hist.querySelector<HTMLElement>('.wx__summary')!;
    summary.textContent = v.summary;
    summary.dataset.status = v.status;
    const dl = this.hist.querySelector('.wx__rows')!;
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
    this.hist.querySelector('.wx__note')!.textContent = v.timeNote;
    this.hist.querySelector<HTMLInputElement>('[data-hist="weather"]')!.checked = v.weatherEffects;
    this.hist.querySelector<HTMLInputElement>('[data-hist="marker"]')!.checked = v.sunMarker;
  }

  showCreative(v: CreativeView): void {
    for (const b of this.creative.querySelectorAll<HTMLButtonElement>('[data-preset]')) {
      const id = b.dataset.preset!;
      const on = id === `w-${v.weather}` || id === `l-${v.look}`;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    }
    if (document.activeElement !== this.slider) this.slider.value = String(v.minutes);
    this.creative.querySelector('.wx__clock')!.textContent = v.clock;
    this.creative.querySelector('.wx__sun')!.textContent = v.sunText;
    this.creative.querySelector<HTMLInputElement>('[data-creative="marker"]')!.checked =
      v.sunMarker;
  }
}
