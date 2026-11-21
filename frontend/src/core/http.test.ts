import { describe, expect, it, vi } from 'vitest';
import { NetworkError, RateLimitError } from './errors';
import { fetchWithRetry, redact } from './http';

const noSleep = vi.fn(async () => undefined);

function res(status: number, headers: Record<string, string> = {}): Response {
  return new Response(status === 204 ? null : '{}', { status, headers });
}

describe('fetchWithRetry', () => {
  it('retries 429 then succeeds, honouring Retry-After', async () => {
    const sleep = vi.fn(async () => undefined);
    const f = vi
      .fn()
      .mockResolvedValueOnce(res(429, { 'retry-after': '3' }))
      .mockResolvedValueOnce(res(200));
    const r = await fetchWithRetry('u', {}, { fetchImpl: f, sleep });
    expect(r.status).toBe(200);
    expect(f).toHaveBeenCalledTimes(2);
    expect((sleep.mock.calls[0] as unknown[])[0]).toBeGreaterThanOrEqual(3000);
  });

  it('throws RateLimitError after exhausting retries', async () => {
    const f = vi.fn().mockImplementation(async () => res(429));
    await expect(
      fetchWithRetry('u', {}, { fetchImpl: f, sleep: noSleep, retries: 2 }),
    ).rejects.toBeInstanceOf(RateLimitError);
    expect(f).toHaveBeenCalledTimes(3);
  });

  it('retries network failures, then throws NetworkError', async () => {
    const f = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    await expect(
      fetchWithRetry('u', {}, { fetchImpl: f, sleep: noSleep, retries: 1 }),
    ).rejects.toBeInstanceOf(NetworkError);
  });

  it('returns other 4xx without retrying', async () => {
    const f = vi.fn().mockResolvedValue(res(404));
    expect((await fetchWithRetry('u', {}, { fetchImpl: f, sleep: noSleep })).status).toBe(404);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('lets aborts through unchanged', async () => {
    const ctl = new AbortController();
    ctl.abort();
    const f = vi.fn().mockRejectedValue(new DOMException('aborted', 'AbortError'));
    await expect(
      fetchWithRetry('u', {}, { fetchImpl: f, signal: ctl.signal }),
    ).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('redacts tokens', () => {
    expect(redact('https://x/y?a=1&access_token=MLY|secret|x&b=2')).toBe(
      'https://x/y?a=1&access_token=…&b=2',
    );
  });
});
