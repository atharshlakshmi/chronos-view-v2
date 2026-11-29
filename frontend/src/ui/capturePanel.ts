import { icons } from './icons';

const PREF_KEY = 'chronos.details';

/**
 * Top-left card about the photo on screen: when it was taken and the weather, at a glance,
 * with everything else (weather details, capture-time check, photo facts) in a Details
 * dropdown. InfoPanel and WeatherPanel fill its slots.
 */
export class CapturePanel {
  readonly el: HTMLElement;
  /** Body of the "Weather & sun" section. */
  readonly weatherBody: HTMLElement;
  /** Body of the "Photo" section. */
  readonly photoBody: HTMLElement;
  /** Where the years row (Timeline) lives: under the date, above Details. */
  readonly yearsSlot: HTMLElement;
  private readonly icon: HTMLElement;
  private readonly date: HTMLElement;
  private readonly sub: HTMLElement;
  private readonly compare: HTMLElement;
  private readonly toggle: HTMLButtonElement;
  private readonly body: HTMLElement;

  constructor(container: HTMLElement) {
    this.el = document.createElement('aside');
    this.el.className = 'capture glass';
    this.el.hidden = true;
    this.el.innerHTML = `
      <div class="capture__head">
        <span class="capture__icon"></span>
        <div class="capture__text">
          <div class="capture__date">–</div>
          <div class="capture__sub"></div>
        </div>
      </div>
      <div class="capture__years"></div>
      <div class="capture__compare" hidden></div>
      <button type="button" class="capture__toggle" aria-expanded="false">
        <span>Details</span>${icons.chevron}
      </button>
      <div class="capture__body" hidden>
        <section class="capture__section">
          <h3>Weather &amp; sun</h3>
          <div class="capture__weather"></div>
        </section>
        <section class="capture__section">
          <h3>Photo</h3>
          <div class="capture__photo"></div>
        </section>
      </div>`;
    container.appendChild(this.el);
    this.icon = this.el.querySelector('.capture__icon')!;
    this.date = this.el.querySelector('.capture__date')!;
    this.sub = this.el.querySelector('.capture__sub')!;
    this.compare = this.el.querySelector('.capture__compare')!;
    this.yearsSlot = this.el.querySelector('.capture__years')!;
    this.toggle = this.el.querySelector('.capture__toggle')!;
    this.body = this.el.querySelector('.capture__body')!;
    this.weatherBody = this.el.querySelector('.capture__weather')!;
    this.photoBody = this.el.querySelector('.capture__photo')!;
    this.toggle.addEventListener('click', () => {
      const open = this.body.hidden === true;
      this.setOpen(open);
      try {
        localStorage.setItem(PREF_KEY, open ? '1' : '0');
      } catch {
        // not remembered
      }
    });
    let open = false;
    try {
      open = localStorage.getItem(PREF_KEY) === '1';
    } catch {
      // default: closed
    }
    this.setOpen(open);
  }

  setOpen(open: boolean): void {
    this.body.hidden = !open;
    this.toggle.setAttribute('aria-expanded', String(open));
    this.toggle.querySelector('span')!.textContent = open ? 'Less' : 'Details';
  }

  /** The at-a-glance lines: date, then time and weather. */
  setHeadline(date: string, sub: string, iconSvg: string): void {
    this.el.hidden = false;
    this.date.textContent = date;
    this.sub.textContent = sub;
    this.icon.innerHTML = iconSvg;
  }

  /** "Comparing with 2021 · 8 m apart", or null when not comparing. */
  setCompare(text: string | null): void {
    this.compare.hidden = !text;
    this.compare.textContent = text ?? '';
  }
}

/** A definition list of label/value rows (shared by the card's sections). */
export function renderRows(rows: [string, string][], cls = 'rows'): HTMLDListElement {
  const dl = document.createElement('dl');
  dl.className = cls;
  for (const [k, v] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = v;
    dl.append(dt, dd);
  }
  return dl;
}
