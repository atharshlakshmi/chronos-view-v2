import {
  BackendOfflineError,
  MissingTokenError,
  NetworkError,
  NoImageryError,
  RateLimitError,
} from '../core/errors';

export interface UserMessage {
  text: string;
  kind: 'info' | 'error';
}

/** Map typed errors to what the user sees. */
export function describeError(err: unknown): UserMessage {
  if (err instanceof MissingTokenError) return { kind: 'error', text: err.message };
  if (err instanceof NoImageryError) return { kind: 'info', text: err.message };
  if (err instanceof RateLimitError) {
    const s = err.retryAfterMs ? ` (about ${Math.ceil(err.retryAfterMs / 1000)} s)` : '';
    return {
      kind: 'error',
      text: `Mapillary is rate-limiting us. Wait a moment and try again${s}.`,
    };
  }
  if (err instanceof BackendOfflineError) {
    return {
      kind: 'info',
      text: 'Backend offline: ML features are disabled. Everything else still works.',
    };
  }
  if (err instanceof NetworkError)
    return { kind: 'error', text: `Network problem: ${err.message}` };
  return { kind: 'error', text: err instanceof Error ? err.message : String(err) };
}
