import { BackendOfflineError } from '../core/errors';

export interface Health {
  status: 'ok';
  device: string;
  torch: string | null;
}

/** GET /health with a short timeout. Throws BackendOfflineError; callers must fail soft. */
export async function fetchHealth(baseUrl: string, timeoutMs = 2000): Promise<Health> {
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as Health;
  } catch (err) {
    throw new BackendOfflineError(`Backend unreachable at ${baseUrl}`, { cause: err });
  }
}
