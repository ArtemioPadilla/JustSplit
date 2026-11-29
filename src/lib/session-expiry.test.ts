// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { signOut } = vi.hoisted(() => ({ signOut: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/stores/auth', () => ({ signOut }));

import {
  consumeSessionExpiredNotice,
  handleSessionExpired,
  isSessionExpiredError,
  reportIfSessionExpired,
  resetSessionExpiryForTests,
} from './session-expiry';

const replace = vi.fn();

function at(pathname: string, search = '') {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, pathname, search, replace },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  resetSessionExpiryForTests();
  at('/expenses/new/');
});

describe('isSessionExpiredError (plan B21b)', () => {
  it('recognises an expired JWT, a revoked refresh token and a 401', () => {
    expect(
      isSessionExpiredError(
        new Error('RelationalSupabaseAdapter: getDocument(x/y) failed: JWT expired'),
      ),
    ).toBe(true);
    expect(isSessionExpiredError({ code: 'PGRST301', message: 'x' })).toBe(true);
    expect(
      isSessionExpiredError({ name: 'AuthApiError', code: 'refresh_token_not_found', status: 400 }),
    ).toBe(true);
    expect(isSessionExpiredError(new Error('Invalid Refresh Token: Refresh Token Not Found'))).toBe(
      true,
    );
    expect(isSessionExpiredError({ status: 401 })).toBe(true);
  });

  it('does not treat other failures as an expired session', () => {
    expect(isSessionExpiredError(new Error('new row violates row-level security policy'))).toBe(
      false,
    );
    expect(isSessionExpiredError({ status: 500 })).toBe(false);
    expect(isSessionExpiredError(new TypeError('Failed to fetch'))).toBe(false);
    expect(isSessionExpiredError(undefined)).toBe(false);
  });
});

describe('handleSessionExpired', () => {
  it('signs out locally, leaves a notice, and sends the person to sign in with the page to come back to', async () => {
    at('/expenses/new/', '?group=g1');
    await handleSessionExpired();
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith('/auth/signin/?next=%2Fexpenses%2Fnew%2F%3Fgroup%3Dg1');
    expect(consumeSessionExpiredNotice()).toBe(true);
    expect(consumeSessionExpiredNotice()).toBe(false);
  });

  it('runs once even when several failing requests report at the same time', async () => {
    await Promise.all([handleSessionExpired(), handleSessionExpired(), handleSessionExpired()]);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it('still redirects when the sign-out itself throws', async () => {
    signOut.mockRejectedValueOnce(new Error('boom'));
    await handleSessionExpired();
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it('does nothing on an /auth/ page (the person is already signing in)', async () => {
    at('/auth/signin/');
    await handleSessionExpired();
    expect(signOut).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it('reportIfSessionExpired ignores unrelated errors', async () => {
    reportIfSessionExpired(new Error('network'));
    await Promise.resolve();
    expect(signOut).not.toHaveBeenCalled();
  });
});
