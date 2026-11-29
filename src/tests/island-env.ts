import { vi } from 'vitest';
import { $preferredCurrency, $rateCache, clearRateCache } from '@/stores/preferences';

/**
 * Test doubles for the two process-external things every signed-in island
 * render reaches without the test asking (B21n).
 *
 * `fetchExchangeRate` (rates.ts) calls the live open.er-api.com whenever a
 * foreign-currency row or the exchange ticker is on screen. Unstubbed, the
 * rows stay behind a "Loading" skeleton for as long as that request takes
 * (so `findByText`'s 1s window is a race against the network), and a request
 * still in flight when jsdom is torn down writes to `window`-backed stores
 * afterwards ("window is not defined"). Call this from `beforeEach`: tests
 * that use `vi.unstubAllGlobals()` would otherwise drop it for later tests.
 */
export function stubRatesFetch(): void {
  const rates = { USD: 2, EUR: 0.5, GBP: 0.4, MXN: 20, CAD: 1.4, JPY: 150 };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      statusText: 'OK',
      json: async () => ({ result: 'success', rates }),
    })),
  );
  // The persisted rate cache is module state shared by every test in a file.
  clearRateCache();
}

/**
 * Factory for `vi.mock('idb-keyval', ...)`: an in-memory stand-in. jsdom has no
 * IndexedDB, so the real persister fails its restore on every signed-in render,
 * which renders the recovery notice and lazily imports its dialog stack, work
 * that can outlive the test.
 */
export function createIdbKeyvalStub() {
  const store = new Map<IDBValidKey, unknown>();
  return {
    get: vi.fn(async (key: IDBValidKey) => store.get(key)),
    set: vi.fn(async (key: IDBValidKey, value: unknown) => {
      store.set(key, value);
    }),
    del: vi.fn(async (key: IDBValidKey) => {
      store.delete(key);
    }),
    keys: vi.fn(async () => Array.from(store.keys())),
  };
}

/**
 * Keeps the persisted stores (`@nanostores/persistent`) mounted for the life of the test file.
 * When the last subscriber of one leaves, nanostores schedules its unmount (a `window.removeEventListener`)
 * 1s later; for a file's last test that is after jsdom is torn down, and it throws
 * "window is not defined" as an unhandled error attributed to whichever file ran. Call at module scope.
 */
export function keepPersistedStoresMounted(): void {
  $preferredCurrency.listen(() => {});
  $rateCache.listen(() => {});
}
