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
}

/**
 * Weather and sun at capture time, in the capture card (headline + "Weather & sun"). The
 * capture-time choice and the sun marker were removed on the owner's request (12-07); the
 * time is still corrected automatically (WeatherController).
 */
export class WeatherPanel {
  private readonly summary: HTMLElement;
  private readonly rows: HTMLElement;

  constructor(private readonly card: CapturePanel) {
    const body = card.weatherBody;
    body.innerHTML = `
      <div class="wx__summary"></div>
      <div class="wx__rows"></div>
      <p class="wx__credit">Weather: <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com</a> (ERA5, CC BY 4.0) · Sun: suncalc</p>`;
    this.summary = body.querySelector('.wx__summary')!;
    this.rows = body.querySelector('.wx__rows')!;
  }

  show(v: HistoricalView): void {
    this.card.setHeadline(v.headline.date, v.headline.sub, v.headline.icon);
    this.summary.textContent = v.summary;
    this.summary.dataset.status = v.status;
    this.rows.replaceChildren(renderRows(v.rows));
  }
}
