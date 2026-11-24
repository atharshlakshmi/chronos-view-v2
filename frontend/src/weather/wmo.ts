/** WMO weather interpretation codes (as returned by Open-Meteo's `weather_code`). */

export type WeatherKind = 'clear' | 'cloudy' | 'fog' | 'drizzle' | 'rain' | 'snow' | 'storm';

export interface WeatherCodeInfo {
  label: string;
  kind: WeatherKind;
  /** 0..1, how heavy the precipitation (or fog) is. */
  intensity: number;
}

const CODES: Record<number, WeatherCodeInfo> = {
  0: { label: 'Clear sky', kind: 'clear', intensity: 0 },
  1: { label: 'Mainly clear', kind: 'clear', intensity: 0 },
  2: { label: 'Partly cloudy', kind: 'cloudy', intensity: 0 },
  3: { label: 'Overcast', kind: 'cloudy', intensity: 0 },
  45: { label: 'Fog', kind: 'fog', intensity: 0.7 },
  48: { label: 'Freezing fog', kind: 'fog', intensity: 0.8 },
  51: { label: 'Light drizzle', kind: 'drizzle', intensity: 0.2 },
  53: { label: 'Drizzle', kind: 'drizzle', intensity: 0.3 },
  55: { label: 'Heavy drizzle', kind: 'drizzle', intensity: 0.4 },
  56: { label: 'Freezing drizzle', kind: 'drizzle', intensity: 0.3 },
  57: { label: 'Heavy freezing drizzle', kind: 'drizzle', intensity: 0.4 },
  61: { label: 'Light rain', kind: 'rain', intensity: 0.4 },
  63: { label: 'Rain', kind: 'rain', intensity: 0.65 },
  65: { label: 'Heavy rain', kind: 'rain', intensity: 0.9 },
  66: { label: 'Freezing rain', kind: 'rain', intensity: 0.5 },
  67: { label: 'Heavy freezing rain', kind: 'rain', intensity: 0.85 },
  71: { label: 'Light snow', kind: 'snow', intensity: 0.4 },
  73: { label: 'Snow', kind: 'snow', intensity: 0.65 },
  75: { label: 'Heavy snow', kind: 'snow', intensity: 0.9 },
  77: { label: 'Snow grains', kind: 'snow', intensity: 0.3 },
  80: { label: 'Light showers', kind: 'rain', intensity: 0.45 },
  81: { label: 'Showers', kind: 'rain', intensity: 0.7 },
  82: { label: 'Violent showers', kind: 'rain', intensity: 1 },
  85: { label: 'Snow showers', kind: 'snow', intensity: 0.5 },
  86: { label: 'Heavy snow showers', kind: 'snow', intensity: 0.85 },
  95: { label: 'Thunderstorm', kind: 'storm', intensity: 0.9 },
  96: { label: 'Thunderstorm with hail', kind: 'storm', intensity: 1 },
  99: { label: 'Thunderstorm with heavy hail', kind: 'storm', intensity: 1 },
};

export function describeWeatherCode(code: number | null): WeatherCodeInfo {
  if (code === null) return { label: 'Unknown', kind: 'cloudy', intensity: 0 };
  return CODES[code] ?? { label: `Code ${code}`, kind: 'cloudy', intensity: 0 };
}
