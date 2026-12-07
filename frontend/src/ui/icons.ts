/** Small inline stroke icons (24×24, currentColor), so the UI needs no icon font. */
import type { WeatherKind } from '../weather/wmo';

const svg = (body: string, cls = ''): string =>
  `<svg class="icon ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const CLOUD = '<path d="M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.1 11.1 3.5 3.5 0 0 0 7 18z"/>';
const RAISED_CLOUD = '<path d="M7 15h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.1 8.1 3.5 3.5 0 0 0 7 15z"/>';

export const icons = {
  logo: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>'),
  download: svg('<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14"/>'),
  sliders: svg(
    '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  ),
  wand: svg(
    '<path d="m4 20 11-11M14 4l1 2.5L17.5 7.5 15 8.5 14 11l-1-2.5L10.5 7.5 13 6.5z"/><path d="M19 13v3M17.5 14.5h3M8 3v2M7 4h2"/>',
  ),
  route: svg(
    '<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18h7a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h7"/>',
  ),
  search: svg('<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>'),
  expand: svg('<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/>'),
  collapse: svg('<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/>'),
  chevron: svg('<path d="m6 9 6 6 6-6"/>', 'icon--chevron'),
  sun: svg(
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  ),
  moon: svg('<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>'),
  cloud: svg(CLOUD),
  fog: svg('<path d="M4 9h16M6 13h12M4 17h16"/>'),
  rain: svg(`${RAISED_CLOUD}<path d="M8 18l-1 3M12 18l-1 3M16 18l-1 3"/>`),
  snow: svg(`${RAISED_CLOUD}<path d="M8 19h.01M12 21h.01M16 19h.01"/>`),
  storm: svg(`${RAISED_CLOUD}<path d="m12 15-2 4h4l-2 4"/>`),
  // Tour card (Stage 4c redesign)
  play: svg('<path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/>'),
  pause: svg('<path d="M8 5v14M16 5v14" stroke-width="3"/>'),
  stop: svg('<rect x="6.5" y="6.5" width="11" height="11" rx="1.5" fill="currentColor"/>'),
  prev: svg('<path d="m14.5 6-6 6 6 6"/>'),
  next: svg('<path d="m9.5 6 6 6-6 6"/>'),
  record: svg('<circle cx="12" cy="12" r="5" fill="currentColor"/>'),
  follow: svg('<path d="M5 12h13M13 6.5 18.5 12 13 17.5"/>'),
  close: svg('<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>'),
};

/** Icon for a weather kind; a clear sky after sunset shows the moon. */
export function weatherIcon(kind: WeatherKind | null, sunUp: boolean): string {
  switch (kind) {
    case 'clear':
      return sunUp ? icons.sun : icons.moon;
    case 'fog':
      return icons.fog;
    case 'drizzle':
    case 'rain':
      return icons.rain;
    case 'snow':
      return icons.snow;
    case 'storm':
      return icons.storm;
    case 'cloudy':
      return icons.cloud;
    default:
      return sunUp ? icons.sun : icons.moon;
  }
}
