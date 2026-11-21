/** Typed errors; the UI maps each one to a user-facing message. */

export class ChronosError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** No Mapillary token configured in .env. */
export class MissingTokenError extends ChronosError {}

/** No panorama found near the requested location. */
export class NoImageryError extends ChronosError {}

/** An upstream API returned HTTP 429 (or equivalent). */
export class RateLimitError extends ChronosError {
  constructor(
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

/** The FastAPI backend is unreachable; backend features must disable themselves. */
export class BackendOfflineError extends ChronosError {}

/** Any other network failure. */
export class NetworkError extends ChronosError {}
