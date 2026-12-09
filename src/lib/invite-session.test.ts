// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  INVITE_STASH_KEY,
  clearStashedInviteCode,
  readStashedInviteCode,
  stashInviteCode,
  takeInviteFromLocation,
} from './invite-session';

/**
 * F10b (spec F10 §3.1): the invitation link is `/auth/signup/#invite=CODE`. The fragment is never
 * sent to a server; the island keeps the code in sessionStorage (it survives a reload and the
 * confirmation round trip in the same tab) and removes it from the address bar.
 */
describe('takeInviteFromLocation', () => {
  beforeEach(() => {
    sessionStorage.clear();
    window.history.replaceState(
      {},
      '',
      '/auth/signup/?next=%2Fgroups%2Flist#invite=k7qm2xra9fjdtw4p',
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState({}, '', '/');
  });

  it('returns the formatted code, stashes it and strips the fragment (keeping path and query)', () => {
    const replace = vi.spyOn(window.history, 'replaceState');
    expect(takeInviteFromLocation()).toBe('K7QM-2XRA-9FJD-TW4P');
    expect(sessionStorage.getItem(INVITE_STASH_KEY)).toBe('K7QM-2XRA-9FJD-TW4P');
    expect(replace).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe('');
    expect(window.location.pathname + window.location.search).toBe(
      '/auth/signup/?next=%2Fgroups%2Flist',
    );
  });

  it('falls back to the stashed code after the fragment is gone (a reload)', () => {
    takeInviteFromLocation();
    expect(takeInviteFromLocation()).toBe('K7QM-2XRA-9FJD-TW4P');
  });

  it('a new fragment replaces an older stash', () => {
    stashInviteCode('AAAA-AAAA-AAAA-AAAA');
    expect(takeInviteFromLocation()).toBe('K7QM-2XRA-9FJD-TW4P');
  });

  it('is null with no fragment and nothing stashed, and leaves the URL alone', () => {
    sessionStorage.clear();
    window.history.replaceState({}, '', '/auth/signup/');
    const replace = vi.spyOn(window.history, 'replaceState');
    expect(takeInviteFromLocation()).toBeNull();
    expect(replace).not.toHaveBeenCalled();
  });

  it('works when sessionStorage is unavailable (private mode): the fragment still yields the code', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(takeInviteFromLocation()).toBe('K7QM-2XRA-9FJD-TW4P');
  });

  it('stash helpers round-trip and clear', () => {
    stashInviteCode('K7QM-2XRA-9FJD-TW4P');
    expect(readStashedInviteCode()).toBe('K7QM-2XRA-9FJD-TW4P');
    clearStashedInviteCode();
    expect(readStashedInviteCode()).toBeNull();
  });
});
