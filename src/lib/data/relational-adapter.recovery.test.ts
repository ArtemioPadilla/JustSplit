// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { RelationalSupabaseAdapter } from './relational-adapter';
import { schemaMap } from './schema-map';

/**
 * Plan B21f (risk:high, tdd-tier:strict). Behaviour contract: a live
 * subscription that missed events while its socket was down must catch up.
 * It refetches (1) when the channel comes back SUBSCRIBED after an error,
 * timeout or close, (2) when the browser comes back online, and (3) when the
 * tab becomes visible again; never while hidden, and never after unsubscribe.
 */
type Status = 'SUBSCRIBED' | 'CHANNEL_ERROR' | 'TIMED_OUT' | 'CLOSED';

function setup() {
  let status: ((s: Status) => void) | undefined;
  const channel = {
    on: vi.fn(() => channel),
    subscribe: vi.fn((cb?: (s: Status) => void) => {
      status = cb;
      return channel;
    }),
  };
  // A thenable builder: every awaited query resolves to the current rows.
  const rows: { data: unknown; error: null } = { data: [{ id: 'e1' }], error: null };
  const builder: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'order', 'range', 'limit']) builder[m] = vi.fn(() => builder);
  builder.maybeSingle = vi.fn(() => Promise.resolve({ data: { id: 'e1' }, error: null }));
  builder.then = (f: (v: unknown) => unknown) => Promise.resolve(rows).then(f);
  const client = {
    from: vi.fn(() => builder),
    channel: vi.fn(() => channel),
    removeChannel: vi.fn(() => Promise.resolve('ok')),
  };
  const adapter = new RelationalSupabaseAdapter(() => client as unknown as SupabaseClient, {
    schemaMap,
  });
  return { adapter, emit: (s: Status) => status!(s) };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => setVisibility('visible'));
afterEach(() => vi.restoreAllMocks());

describe.each([
  [
    'subscribeToQuery',
    (a: RelationalSupabaseAdapter, cb: () => void) => a.subscribeToQuery('expenses', [], cb),
  ],
  [
    'subscribe',
    (a: RelationalSupabaseAdapter, cb: () => void) => a.subscribe('expenses', 'e1', cb),
  ],
] as const)('%s recovers from a gap', (_name, open) => {
  it('does not refetch on the first SUBSCRIBED, but does on SUBSCRIBED after a drop', async () => {
    const { adapter, emit } = setup();
    const cb = vi.fn();
    open(adapter, cb);
    await flush();
    expect(cb).toHaveBeenCalledTimes(1);

    emit('SUBSCRIBED');
    await flush();
    expect(cb).toHaveBeenCalledTimes(1);

    emit('CHANNEL_ERROR');
    emit('SUBSCRIBED');
    await flush();
    expect(cb).toHaveBeenCalledTimes(2);

    emit('TIMED_OUT');
    emit('SUBSCRIBED');
    await flush();
    expect(cb).toHaveBeenCalledTimes(3);

    emit('CLOSED');
    emit('SUBSCRIBED');
    await flush();
    expect(cb).toHaveBeenCalledTimes(4);
  });

  it('refetches when the browser comes back online and when the tab becomes visible, not while hidden', async () => {
    const { adapter } = setup();
    const cb = vi.fn();
    open(adapter, cb);
    await flush();
    cb.mockClear();

    window.dispatchEvent(new Event('online'));
    await flush();
    expect(cb).toHaveBeenCalledTimes(1);

    setVisibility('hidden');
    await flush();
    expect(cb).toHaveBeenCalledTimes(1);

    setVisibility('visible');
    await flush();
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it('stops listening after unsubscribe', async () => {
    const { adapter, emit } = setup();
    const cb = vi.fn();
    const unsubscribe = open(adapter, cb);
    await flush();
    cb.mockClear();
    unsubscribe();

    window.dispatchEvent(new Event('online'));
    setVisibility('visible');
    emit('CHANNEL_ERROR');
    emit('SUBSCRIBED');
    await flush();
    expect(cb).not.toHaveBeenCalled();
  });
});
