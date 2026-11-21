/** App config read from VITE_* variables in the repo-root .env. */

export interface AppConfig {
  mapillaryToken: string | null;
  backendUrl: string;
  start: { lat: number; lng: number };
}

function num(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return value !== undefined && value !== '' && Number.isFinite(n) ? n : fallback;
}

export function loadConfig(env: Record<string, string | undefined> = import.meta.env): AppConfig {
  const token = env.VITE_MAPILLARY_TOKEN?.trim();
  return {
    // The .env.example placeholder counts as "no token".
    mapillaryToken: token && !token.includes('replace_me') ? token : null,
    backendUrl: env.VITE_BACKEND_URL?.trim() || 'http://localhost:8000',
    start: {
      lat: num(env.VITE_START_LAT, 60.16786),
      lng: num(env.VITE_START_LNG, 24.95529),
    },
  };
}
