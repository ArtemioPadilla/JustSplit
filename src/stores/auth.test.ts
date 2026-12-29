// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JustSplitProfile } from '@/schemas/profile';

// `vi.mock` factories are hoisted above imports/top-level statements, so the
// mocked values must be created through `vi.hoisted` to avoid a TDZ error.
const {
  signInWithOAuthRedirect,
  waitForSession,
  signUpWithEmailRedirect,
  resendSignupEmail,
  authAdapter,
  profileStore,
  clearPersistedQueryCache,
} = vi.hoisted(() => ({
  signInWithOAuthRedirect: vi.fn(),
  waitForSession: vi.fn(),
  signUpWithEmailRedirect: vi.fn(),
  resendSignupEmail: vi.fn(),
  authAdapter: {
    signIn: vi.fn().mockResolvedValue(undefined),
    signUp: vi.fn().mockResolvedValue(undefined),
    signOut: vi.fn().mockResolvedValue(undefined),
    resetPassword: vi.fn().mockResolvedValue(undefined),
    updatePassword: vi.fn().mockResolvedValue(undefined),
    updateDisplayProfile: vi.fn().mockResolvedValue(undefined),
  },
  profileStore: {
    get: vi.fn(),
    set: vi.fn(),
    update: vi.fn().mockResolvedValue(undefined),
  },
  clearPersistedQueryCache: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/lib/data/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/data/client')>()),
  signInWithOAuthRedirect,
  signUpWithEmailRedirect,
  resendSignupEmail,
  waitForSession,
}));
vi.mock('@/lib/data/adapter', () => ({ authAdapter, profileStore }));
// The sign-out wipe must never depend on the Query client chunk (plan B19): it is
// lazy on /auth/* and can fail to load (network drop, deploy skew) AFTER the
// session is already gone, which would leave the signed-out user's persisted
// cache on the device. The wipe comes from the tiny key module instead, and
// this mock makes any import of the Query client chunk fail.
vi.mock('@/lib/query-cache-key', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/query-cache-key')>()),
  clearPersistedQueryCache,
}));
vi.mock('@/lib/queryClient', () => {
  throw new Error('chunk load failed: /_astro/queryClient.js');
});

import {
  completeOAuthSignIn,
  $profile,
  $user,
  resetPassword,
  signIn,
  signInWithGoogle,
  signOut,
  signUp,
  resendConfirmation,
  toGuardUser,
  updateDisplayProfile,
  updatePassword,
} from './auth';

const user = {
  uid: 'u1',
  email: 'ana@example.com',
  displayName: 'Ana',
  photoURL: null,
  emailVerified: true,
};

describe('stores/auth actions (plan B4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    $user.set(null);
    $profile.set(null);
    // jsdom's default origin.
    window.history.replaceState(null, '', 'http://localhost:3000/auth/signin');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('signIn delegates to authAdapter.signIn', async () => {
    await signIn('ana@example.com', 'hunter22');
    expect(authAdapter.signIn).toHaveBeenCalledWith('ana@example.com', 'hunter22');
  });

  it('signUp sends the confirmation link to /auth/callback/ on the current origin (plan B21q)', async () => {
    signUpWithEmailRedirect.mockResolvedValue({ needsConfirmation: false, error: null });
    await expect(signUp('ana@example.com', 'hunter22', 'Ana')).resolves.toEqual({
      needsConfirmation: false,
    });
    expect(signUpWithEmailRedirect).toHaveBeenCalledWith(
      'ana@example.com',
      'hunter22',
      'Ana',
      'http://localhost:3000/auth/callback/',
    );
  });

  it('signUp carries an invitation code to the sign-up call, and sends none otherwise (F10b)', async () => {
    signUpWithEmailRedirect.mockResolvedValue({ needsConfirmation: true, error: null });
    await signUp('ana@example.com', 'hunter22', 'Ana', 'K7QM-2XRA-9FJD-TW4P');
    expect(signUpWithEmailRedirect).toHaveBeenLastCalledWith(
      'ana@example.com',
      'hunter22',
      'Ana',
      'http://localhost:3000/auth/callback/',
      undefined,
      'K7QM-2XRA-9FJD-TW4P',
    );
  });

  it('signUp reports when the address must be confirmed first, and throws the SDK error', async () => {
    signUpWithEmailRedirect.mockResolvedValue({ needsConfirmation: true, error: null });
    await expect(signUp('ana@example.com', 'hunter22', 'Ana')).resolves.toEqual({
      needsConfirmation: true,
    });
    const failure = new Error('over_email_send_rate_limit');
    signUpWithEmailRedirect.mockResolvedValue({ needsConfirmation: false, error: failure });
    await expect(signUp('ana@example.com', 'hunter22', 'Ana')).rejects.toBe(failure);
  });

  it('resendConfirmation sends the link to /auth/callback/ again and throws the SDK error (plan B21q)', async () => {
    resendSignupEmail.mockResolvedValue({ error: null });
    await expect(resendConfirmation('ana@example.com')).resolves.toBeUndefined();
    expect(resendSignupEmail).toHaveBeenCalledWith(
      'ana@example.com',
      'http://localhost:3000/auth/callback/',
    );
    const failure = new Error('over_email_send_rate_limit');
    resendSignupEmail.mockResolvedValue({ error: failure });
    await expect(resendConfirmation('ana@example.com')).rejects.toBe(failure);
  });

  it('signOut delegates to authAdapter.signOut', async () => {
    await signOut();
    expect(authAdapter.signOut).toHaveBeenCalled();
  });

  it("signOut clears the persisted Query cache (ADR 0004: it is a copy of the signed-out user's data)", async () => {
    await signOut();
    expect(clearPersistedQueryCache).toHaveBeenCalled();
  });

  it('signOut wipes the cache even when the Query client chunk cannot load (no dependency on it)', async () => {
    await expect(signOut()).resolves.toBeUndefined();
    expect(clearPersistedQueryCache).toHaveBeenCalledWith();
  });

  it('signOut still wipes the cache and the device session when the network sign-out fails (offline)', async () => {
    authAdapter.signOut.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    localStorage.setItem('sb-abc-auth-token', '{"access_token":"t"}');
    localStorage.setItem('cybereco-auth-logs', '[{"userId":"u1"}]');
    await expect(signOut()).resolves.toBeUndefined();
    expect(clearPersistedQueryCache).toHaveBeenCalled();
    expect(localStorage.getItem('sb-abc-auth-token')).toBeNull();
    expect(localStorage.getItem('cybereco-auth-logs')).toBeNull();
  });

  it('signOut keeps an open CyberEco session from signing the person straight back in', async () => {
    sessionStorage.clear();
    const { shouldAutoSignIn } = await import('@/lib/cybereco-auto-signin');
    expect(shouldAutoSignIn()).toBe(true);
    await signOut();
    expect(shouldAutoSignIn()).toBe(false);
    sessionStorage.clear();
  });

  it("signOut removes the auth library's persisted logs (email, name, user id)", async () => {
    localStorage.setItem('cybereco-auth-logs', '[{"userId":"u1"}]');
    localStorage.setItem('cybereco-auth-metrics', '{}');
    await signOut();
    expect(localStorage.getItem('cybereco-auth-logs')).toBeNull();
    expect(localStorage.getItem('cybereco-auth-metrics')).toBeNull();
  });

  it('resetPassword forwards a redirectTo built from withBase on the current origin', async () => {
    await resetPassword('ana@example.com');
    expect(authAdapter.resetPassword).toHaveBeenCalledWith('ana@example.com', {
      redirectTo: 'http://localhost:3000/auth/reset-password/',
    });
  });

  it('updatePassword delegates to authAdapter.updatePassword', async () => {
    await updatePassword('newpassword1');
    expect(authAdapter.updatePassword).toHaveBeenCalledWith('newpassword1');
  });

  it('updateDisplayProfile delegates to authAdapter.updateDisplayProfile', async () => {
    await updateDisplayProfile({ displayName: 'Ana B' });
    expect(authAdapter.updateDisplayProfile).toHaveBeenCalledWith({ displayName: 'Ana B' });
  });

  describe('signInWithGoogle (plan B4 test 8)', () => {
    it('passes redirectTo = withBase("/auth/callback/") on the current origin', async () => {
      signInWithOAuthRedirect.mockResolvedValue({ error: null });
      await signInWithGoogle();
      expect(signInWithOAuthRedirect).toHaveBeenCalledWith(
        'google',
        'http://localhost:3000/auth/callback/',
      );
    });

    it('stashes `next` in sessionStorage rather than passing it through the provider round-trip', async () => {
      signInWithOAuthRedirect.mockResolvedValue({ error: null });
      await signInWithGoogle('/expenses/list');
      expect(sessionStorage.getItem('justsplit:auth:next')).toBe('/expenses/list');
      // Never forwarded as part of the redirect URL:
      const [, redirectTo] = signInWithOAuthRedirect.mock.calls[0] as [string, string];
      expect(redirectTo).not.toContain('expenses');
    });

    it('throws the adapter error instead of swallowing it', async () => {
      signInWithOAuthRedirect.mockResolvedValue({ error: new Error('oauth down') });
      await expect(signInWithGoogle()).rejects.toThrow('oauth down');
    });
  });

  describe('toGuardUser (plan B4)', () => {
    const baseProfile: JustSplitProfile = {
      id: 'u1',
      apps: ['justsplit'],
      permissions: [],
      preferences: { preferredCurrency: 'USD' },
    };

    it('denies (null) when there is no signed-in user', () => {
      expect(toGuardUser(null, null)).toBeNull();
    });

    it('grants roles:["user"] from the session alone, even with no profile row', () => {
      expect(toGuardUser(user, null)).toEqual({ id: 'u1', roles: ['user'], flags: {} });
    });

    it('grants nothing extra when the profile row claims isAdmin:true — roles never come from profiles', () => {
      const guard = toGuardUser(user, { ...baseProfile, isAdmin: true });
      expect(guard).toEqual({ id: 'u1', roles: ['user'], flags: {} });
    });

    it('grants nothing extra when the profile row claims permissions:["admin"]', () => {
      const guard = toGuardUser(user, { ...baseProfile, permissions: ['admin'] });
      expect(guard).toEqual({ id: 'u1', roles: ['user'], flags: {} });
    });
  });
});

describe('completeOAuthSignIn (plan B4 callback)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
  });

  it('waits for the session, then returns the stashed next through safeNext', async () => {
    sessionStorage.setItem('justsplit:auth:next', '/expenses/abc');
    waitForSession.mockResolvedValue({ signedIn: true, error: null });
    await expect(completeOAuthSignIn()).resolves.toBe('/expenses/abc');
    expect(waitForSession).toHaveBeenCalledTimes(1);
  });

  it('an unsafe stashed next still yields /', async () => {
    sessionStorage.setItem('justsplit:auth:next', '//evil.example');
    waitForSession.mockResolvedValue({ signedIn: true, error: null });
    await expect(completeOAuthSignIn()).resolves.toBe('/');
  });

  it('a failed exchange returns the sign-in page and clears the stash', async () => {
    sessionStorage.setItem('justsplit:auth:next', '/expenses/abc');
    waitForSession.mockResolvedValue({ signedIn: false, error: new Error('invalid flow state') });
    await expect(completeOAuthSignIn()).resolves.toBe('/auth/signin/');
    expect(sessionStorage.getItem('justsplit:auth:next')).toBeNull();
  });
});
