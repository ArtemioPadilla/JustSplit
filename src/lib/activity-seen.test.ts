// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACTIVITY_SEEN_KEY_PREFIX,
  activitySeenKey,
  markActivitySeen,
  readActivityLastSeen,
} from './activity-seen';
import { clearAuthLogTraces } from './query-cache-key';

/**
 * The device-local "new since your last visit" marker (F6a, spec F6 §5): one ISO timestamp per user in
 * localStorage, every touch inside try/catch, wiped with the other per-user local state (ADR 0019).
 */
describe('activity last-seen marker', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('is keyed per user under justsplit:activity:lastSeen:<uid>', () => {
    expect(ACTIVITY_SEEN_KEY_PREFIX).toBe('justsplit:activity:lastSeen:');
    expect(activitySeenKey('u1')).toBe('justsplit:activity:lastSeen:u1');
  });

  it('reads null on a first visit, then what was marked', () => {
    expect(readActivityLastSeen('u1')).toBeNull();
    markActivitySeen('u1', new Date('2026-11-15T10:00:00.000Z'));
    expect(readActivityLastSeen('u1')).toBe('2026-11-15T10:00:00.000Z');
    expect(readActivityLastSeen('u2')).toBeNull();
  });

  it('ignores a stored value that is not a date', () => {
    localStorage.setItem(activitySeenKey('u1'), 'garbage');
    expect(readActivityLastSeen('u1')).toBeNull();
  });

  it('survives storage that throws (private browsing, full quota)', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full');
    });
    expect(readActivityLastSeen('u1')).toBeNull();
    expect(() => markActivitySeen('u1', new Date())).not.toThrow();
  });

  it('is removed with the other per-user local state on sign-out / Reset local data', () => {
    markActivitySeen('u1', new Date());
    markActivitySeen('u2', new Date());
    localStorage.setItem('justsplit:theme', 'dark');
    clearAuthLogTraces();
    expect(readActivityLastSeen('u1')).toBeNull();
    expect(readActivityLastSeen('u2')).toBeNull();
    expect(localStorage.getItem('justsplit:theme')).toBe('dark');
  });
});
