import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AUTH_TIMEOUT_MS,
  classifyAuthError,
  signInErrorMessage,
  signUpErrorMessage,
  withAuthTimeout,
} from './auth-errors';

/** Shape of supabase-js's AuthApiError / AuthRetryableFetchError (name, status, code). */
function authError(status: number, code?: string, name = 'AuthApiError') {
  return Object.assign(new Error(code ?? 'x'), { name, status, code });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('classifyAuthError (plan B21b: say what actually went wrong)', () => {
  it('maps wrong credentials (400 / invalid_credentials) to invalid-credentials', () => {
    expect(classifyAuthError(authError(400, 'invalid_credentials'))).toBe('invalid-credentials');
    expect(classifyAuthError(authError(400))).toBe('invalid-credentials');
  });

  it('maps 429 / over_request_rate_limit to rate-limited', () => {
    expect(classifyAuthError(authError(429, 'over_request_rate_limit'))).toBe('rate-limited');
  });

  it('maps a browser reporting no network, and fetch TypeErrors, to offline', () => {
    expect(classifyAuthError(new TypeError('Failed to fetch'))).toBe('offline');
    expect(classifyAuthError(authError(0, undefined, 'AuthRetryableFetchError'))).toBe('offline');
    vi.stubGlobal('navigator', { onLine: false });
    expect(classifyAuthError(authError(400, 'invalid_credentials'))).toBe('offline');
  });

  it('maps a timeout to timeout and everything else (500, unknown) to server', () => {
    expect(classifyAuthError(Object.assign(new Error('t'), { name: 'AuthTimeoutError' }))).toBe(
      'timeout',
    );
    expect(classifyAuthError(authError(500))).toBe('server');
    expect(classifyAuthError(new Error('boom'))).toBe('server');
    expect(classifyAuthError(undefined)).toBe('server');
  });
});

describe('messages', () => {
  it('only wrong credentials say "Incorrect email or password."', () => {
    expect(signInErrorMessage(authError(400, 'invalid_credentials'))).toBe(
      'Incorrect email or password.',
    );
    for (const err of [
      authError(500),
      authError(429, 'over_request_rate_limit'),
      new TypeError('Failed to fetch'),
    ]) {
      expect(signInErrorMessage(err)).not.toMatch(/incorrect/i);
    }
  });

  it('names the rate limit, the offline state and a server fault in plain words', () => {
    expect(signInErrorMessage(authError(429))).toMatch(/too many attempts/i);
    expect(signInErrorMessage(new TypeError('Failed to fetch'))).toMatch(/offline/i);
    expect(signInErrorMessage(authError(503))).toMatch(/our side/i);
  });

  it('sign-up keeps the non-enumerating message for 400/422 and is honest otherwise', () => {
    expect(signUpErrorMessage(authError(422, 'user_already_exists'))).toMatch(
      /may already be in use/i,
    );
    expect(signUpErrorMessage(authError(500))).not.toMatch(/already/i);
  });
});

describe('unconfirmed email (plan B21q)', () => {
  it('tells someone with an unconfirmed address to open the link instead of doubting their password', () => {
    const unconfirmed = authError(400, 'email_not_confirmed');
    expect(classifyAuthError(unconfirmed)).toBe('unconfirmed');
    expect(signInErrorMessage(unconfirmed)).toMatch(/confirm your email/i);
    expect(signInErrorMessage(unconfirmed)).not.toMatch(/incorrect/i);
  });
});

describe('a reachable server that failed is not "offline" (plan B21q)', () => {
  // supabase-js wraps every 5xx (a 500 from GoTrue when it cannot send the confirmation email, a 503
  // from the gateway) in an AuthRetryableFetchError that carries the HTTP status; only status 0 means
  // the request never got an answer. Calling a 5xx "offline" sent people to check a connection that works.
  it.each([500, 502, 503, 504])('classifies a retryable %i as a server fault', (status) => {
    const failure = authError(status, 'unexpected_failure', 'AuthRetryableFetchError');
    expect(classifyAuthError(failure)).toBe('server');
    expect(signUpErrorMessage(failure)).not.toMatch(/offline/i);
    expect(signInErrorMessage(failure)).not.toMatch(/offline/i);
  });

  it('still calls a request that never got an answer offline', () => {
    expect(classifyAuthError(authError(0, undefined, 'AuthRetryableFetchError'))).toBe('offline');
  });
});

describe('withAuthTimeout', () => {
  it('rejects with an AuthTimeoutError when the call hangs, resolves normally otherwise', async () => {
    vi.useFakeTimers();
    const hung = withAuthTimeout(new Promise<void>(() => {}));
    const assertion = expect(hung).rejects.toMatchObject({ name: 'AuthTimeoutError' });
    await vi.advanceTimersByTimeAsync(AUTH_TIMEOUT_MS + 1);
    await assertion;
    await expect(withAuthTimeout(Promise.resolve(7))).resolves.toBe(7);
  });
});

describe('invite_required (F10b, spec F10 §3.1, §4.2)', () => {
  // supabase-js: AuthApiError { message: 'invite_required', status: 403, code: 'unknown' } (observed, F10a).
  const rejected = authError(403, 'unknown');
  rejected.message = 'invite_required';

  it('is its own kind, keyed on the message and never on the status alone', () => {
    expect(classifyAuthError(rejected)).toBe('invite-required');
    expect(classifyAuthError(authError(403, 'unknown'))).toBe('server');
  });

  it('is friendly copy that blames nobody and says what to do', () => {
    const message = signUpErrorMessage(rejected);
    expect(message).toMatch(/invitation/i);
    expect(message).toMatch(/ask/i);
    expect(message).not.toMatch(/invite_required|403|unknown/);
  });

  it('offline still wins (the network, not the invitation, is the problem)', () => {
    vi.stubGlobal('navigator', { onLine: false });
    expect(classifyAuthError(rejected)).toBe('offline');
  });

  it('sign-in never mentions invitations', () => {
    expect(signInErrorMessage(rejected)).not.toMatch(/invitation/i);
  });
});
