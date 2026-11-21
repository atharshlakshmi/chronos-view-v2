import { NetworkError, RateLimitError } from './errors';

export interface RetryOptions {
  retries?: number;
  baseDelayMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && (err.name === 'AbortError' || err.name === 'TimeoutError');
}

/** Retry-After is either seconds or an HTTP date. */
function retryAfterMs(res: Response): number | undefined {
  const h = res.headers.get('retry-after');
  if (!h) return undefined;
  const s = Number(h);
  if (Number.isFinite(s)) return s * 1000;
  const t = Date.parse(h);
  return Number.isFinite(t) ? Math.max(0, t - Date.now()) : undefined;
}

/**
 * fetch with exponential backoff on 429, 5xx and network failures.
 * Other 4xx responses are returned for the caller to interpret. Aborts propagate unchanged.
 */
export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  opts: RetryOptions = {},
): Promise<Response> {
  const { retries = 4, baseDelayMs = 500, signal, fetchImpl = fetch, sleep = defaultSleep } = opts;
  for (let attempt = 0; ; attempt++) {
    const backoff = baseDelayMs * 2 ** attempt * (0.75 + Math.random() * 0.5);
    let res: Response;
    try {
      res = await fetchImpl(url, { ...init, signal });
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) throw err;
      if (attempt >= retries)
        throw new NetworkError(`Network request failed: ${redact(url)}`, { cause: err });
      await sleep(backoff, signal);
      continue;
    }
    if (res.status === 429) {
      const wait = retryAfterMs(res);
      if (attempt >= retries)
        throw new RateLimitError('Too many requests; try again shortly.', wait);
      await sleep(Math.max(backoff, wait ?? 0), signal);
      continue;
    }
    if (res.status >= 500) {
      if (attempt >= retries) throw new NetworkError(`Server error ${res.status}: ${redact(url)}`);
      await sleep(backoff, signal);
      continue;
    }
    return res;
  }
}

/** Strip access tokens from URLs before they reach error messages or logs. */
export function redact(url: string): string {
  return url.replace(/(access_token=)[^&]+/g, '$1…');
}
