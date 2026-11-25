import { renderRows, type CapturePanel } from './capturePanel';

export interface TimeOption {
  hours: number;
  label: string;
}

export interface HistoricalView {
  status: 'loading' | 'ready' | 'unavailable';
  /** Card headline: "Tue 5 May 2026", "15:14 · Mainly clear, 11 °C", weather icon. */
  headline: { date: string; sub: string; icon: string };
  summary: string;
  rows: [string, string][];
  timeNote: string;
  timeOptions: TimeOption[];
  timeSelected: number;
  sunMarker: boolean;
}

export interface WeatherPanelHandlers {
  onSunMarker: (on: boolean) => void;
  onTimeChoice: (hours: number) => void;
}

/** Weather and sun at capture time, in the capture card (headline + "Weather & sun"). */
export class WeatherPanel {
  private readonly summary: HTMLElement;
  private readonly rows: HTMLElement;
  private readonly note: HTMLElement;
  private readonly timeSelect: HTMLSelectElement;
  private readonly marker: HTMLInputElement;

  constructor(
    private readonly card: CapturePanel,
    h: WeatherPanelHandlers,
  ) {
    const body = card.weatherBody;
    body.innerHTML = `
      <div class="wx__summary"></div>
      <div class="wx__rows"></div>
      <label class="field field--stack"><span>Capture time</span><select></select></label>
      <p class="wx__note"></p>
      <label class="check"><input type="checkbox" /> <span>Show the sun in the view</span></label>
      <p class="wx__credit">Weather: <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com</a> (ERA5, CC BY 4.0) · Sun: suncalc</p>`;
    this.summary = body.querySelector('.wx__summary')!;
    this.rows = body.querySelector('.wx__rows')!;
    this.note = body.querySelector('.wx__note')!;
    this.timeSelect = body.querySelector('select')!;
    this.marker = body.querySelector('input')!;
    this.marker.addEventListener('change', () => h.onSunMarker(this.marker.checked));
    this.timeSelect.addEventListener('change', () => h.onTimeChoice(Number(this.timeSelect.value)));
  }

  show(v: HistoricalView): void {
    this.card.setHeadline(v.headline.date, v.headline.sub, v.headline.icon);
    this.summary.textContent = v.summary;
    this.summary.dataset.status = v.status;
    this.rows.replaceChildren(renderRows(v.rows));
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
    this.note.textContent = v.timeNote;
    this.marker.checked = v.sunMarker;
  }
}
