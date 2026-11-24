/** Local time at a capture, from an IANA zone name (Open-Meteo reports it for the location). */

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** Wall-clock fields of an instant in a zone. */
function wallClock(at: Date, timeZone: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of formatter(timeZone).formatToParts(at)) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return out;
}

/** UTC offset of `timeZone` at instant `at`, in minutes (includes daylight saving). */
export function utcOffsetMinutes(timeZone: string, at: Date): number {
  const w = wallClock(at, timeZone);
  const asUtc = Date.UTC(w.year!, w.month! - 1, w.day!, w.hour!, w.minute!, w.second!);
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/** Fallback when the zone is unknown: solar time zone from longitude (no daylight saving). */
export function approxOffsetMinutes(lng: number): number {
  return Math.round(lng / 15) * 60;
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    formatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? '−' : '+';
  const m = Math.abs(minutes);
  return `UTC${sign}${Math.floor(m / 60)}${m % 60 ? `:${pad(m % 60)}` : ''}`;
}

/** "2021-06-14 15:20" in a fixed offset. */
export function formatAtOffset(at: Date, offsetMinutes: number): string {
  const d = new Date(at.getTime() + offsetMinutes * 60_000);
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)}`;
}

/** "15:20" in a fixed offset. */
export function formatClock(at: Date | null, offsetMinutes: number): string {
  if (!at || Number.isNaN(at.getTime())) return '–';
  return new Date(at.getTime() + offsetMinutes * 60_000).toISOString().slice(11, 16);
}

/** Minutes since local midnight. */
export function minutesOfDay(at: Date, offsetMinutes: number): number {
  const d = new Date(at.getTime() + offsetMinutes * 60_000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

/** The instant on the same local day as `at` at `minutes` past local midnight. */
export function atMinutesOfDay(at: Date, offsetMinutes: number, minutes: number): Date {
  const local = new Date(at.getTime() + offsetMinutes * 60_000);
  const midnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  return new Date(midnight + (minutes - offsetMinutes) * 60_000);
}
