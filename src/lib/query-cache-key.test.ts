// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { del, keys } = vi.hoisted(() => ({
  del: vi.fn().mockResolvedValue(undefined),
  keys: vi.fn().mockResolvedValue([]),
}));
vi.mock('idb-keyval', () => ({ del, keys }));

import {
  clearAuthLogTraces,
  clearPersistedQueryCache,
  JUSTSPLIT_QUERY_IDB_KEY,
  purgeOtherUsersQueryCache,
  queryCacheKeyForUser,
} from './query-cache-key';
import * as queryClientModule from './queryClient';

describe('query-cache-key (plan B19: the sign-out wipe needs no Query client chunk)', () => {
  beforeEach(() => {
    del.mockClear();
    keys.mockReset().mockResolvedValue([]);
    localStorage.clear();
  });

  it('deletes the shared persister key by default', async () => {
    await clearPersistedQueryCache();
    expect(del).toHaveBeenCalledWith('justsplit:query');
    expect(JUSTSPLIT_QUERY_IDB_KEY).toBe('justsplit:query');
  });

  it('queryClient re-exports the same key and wipe (one source of truth)', () => {
    expect(queryClientModule.JUSTSPLIT_QUERY_IDB_KEY).toBe(JUSTSPLIT_QUERY_IDB_KEY);
    expect(queryClientModule.clearPersistedQueryCache).toBe(clearPersistedQueryCache);
  });
});

describe('user-scoped persisted cache (plan B21b)', () => {
  beforeEach(() => {
    del.mockClear();
    keys.mockReset().mockResolvedValue([]);
    localStorage.clear();
  });

  it("keys the cache by user id, so one user can never restore another user's copy", () => {
    expect(queryCacheKeyForUser('u1')).toBe('justsplit:query:u1');
    expect(queryCacheKeyForUser('u2')).not.toBe(queryCacheKeyForUser('u1'));
  });

  it('the full wipe removes the legacy shared key and EVERY per-user key, nothing else', async () => {
    keys.mockResolvedValue([
      'justsplit:query:u1',
      'justsplit:query:u2',
      'justsplit:rates-cache',
      'other:key',
    ]);
    await clearPersistedQueryCache();
    expect(del).toHaveBeenCalledWith('justsplit:query');
    expect(del).toHaveBeenCalledWith('justsplit:query:u1');
    expect(del).toHaveBeenCalledWith('justsplit:query:u2');
    expect(del).not.toHaveBeenCalledWith('justsplit:rates-cache');
    expect(del).not.toHaveBeenCalledWith('other:key');
  });

  it("purgeOtherUsersQueryCache keeps the signed-in user's copy and removes the rest", async () => {
    keys.mockResolvedValue(['justsplit:query:u1', 'justsplit:query:u2', 'justsplit:query']);
    await purgeOtherUsersQueryCache('u1');
    expect(del).toHaveBeenCalledWith('justsplit:query:u2');
    expect(del).toHaveBeenCalledWith('justsplit:query');
    expect(del).not.toHaveBeenCalledWith('justsplit:query:u1');
  });

  it("clearAuthLogTraces removes the auth library's persisted logs (email, name, user id) and leaves other keys", () => {
    localStorage.setItem('cybereco-auth-logs', '[{"userId":"u1"}]');
    localStorage.setItem('cybereco-auth-metrics', '{}');
    localStorage.setItem('unrelated', 'x');
    clearAuthLogTraces();
    expect(localStorage.getItem('cybereco-auth-logs')).toBeNull();
    expect(localStorage.getItem('cybereco-auth-metrics')).toBeNull();
    expect(localStorage.getItem('unrelated')).toBe('x');
  });
});
