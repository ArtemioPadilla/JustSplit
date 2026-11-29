import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTimeoutFetch } from './fetch-timeout';

/**
 * B21e behaviour contract: a Supabase request that never answers becomes an error
 * after the timeout (so screens reach their error state with Retry), without
 * cutting short uploads or breaking a caller's own abort.
 */
function hangingFetch() {
  return vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () =>
        reject(init.signal?.reason ?? new Error('aborted')),
      );
    });
  });
}

describe('createTimeoutFetch (B21e)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('rejects a request that never answers once the timeout passes', async () => {
    const timed = createTimeoutFetch(15_000, hangingFetch());
    const pending = timed('http://x/rest/v1/expenses');
    const assertion = expect(pending).rejects.toBeDefined();
    await vi.advanceTimersByTimeAsync(15_001);
    await assertion;
  });

  it('passes a fast response through and clears its timer', async () => {
    const base = vi.fn(async () => new Response('ok'));
    const timed = createTimeoutFetch(15_000, base);
    const res = await timed('http://x/rest/v1/expenses');
    expect(await res.text()).toBe('ok');
    expect(vi.getTimerCount()).toBe(0);
  });

  it("still honours the caller's own abort signal", async () => {
    const timed = createTimeoutFetch(15_000, hangingFetch());
    const caller = new AbortController();
    const pending = timed('http://x/rest/v1/expenses', { signal: caller.signal });
    const assertion = expect(pending).rejects.toBeDefined();
    caller.abort(new Error('caller gave up'));
    await assertion;
  });

  it('leaves storage transfers alone: a slow upload is not a hung request', async () => {
    const base = vi.fn(
      async (_i: RequestInfo | URL, init?: RequestInit) =>
        new Response(String(init?.signal ?? 'none')),
    );
    const timed = createTimeoutFetch(15_000, base);
    const res = await timed('http://x/storage/v1/object/receipts/a.png', { method: 'POST' });
    expect(await res.text()).toBe('none');
  });
});
