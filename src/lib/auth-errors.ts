import { isOffline } from '@/lib/offline-write';

/**
 * What went wrong in a sign-in or sign-up attempt, as far as the person can act on it
 * (plan B21b). Before this every failure said "Incorrect email or password.", which
 * tells someone with a correct password to doubt it (and maybe reset it) during an
 * outage or a rate limit. Reads the shape supabase-js errors carry (`name`, `status`,
 * `code`) without importing the SDK, which only `src/lib/data/` may do.
 */
export type AuthFailureKind =
  | 'invalid-credentials'
  | 'unconfirmed'
  | 'rate-limited'
  | 'offline'
  | 'timeout'
  | 'server'
  | 'invite-required';

interface ErrorLike {
  message?: unknown;
  name?: unknown;
  status?: unknown;
  code?: unknown;
}

export function classifyAuthError(error: unknown): AuthFailureKind {
  if (isOffline()) return 'offline';
  const e: ErrorLike = typeof error === 'object' && error !== null ? error : {};
  if (e.name === 'AuthTimeoutError') return 'timeout';
  // The Before User Created hook (F10a, ADR 0032) rejects with 403 and the message `invite_required`.
  // Keyed on the message, never the status alone: other 403s are not about invitations.
  if (e.message === 'invite_required') return 'invite-required';
  // A fetch that never got an answer: a TypeError from fetch, or supabase-js's retryable-fetch wrapper with
  // status 0. The wrapper also carries real 5xx statuses (GoTrue's 500 when it cannot send the confirmation
  // email, a gateway 503): the server answered, so the connection is fine and those fall through to 'server'.
  if (error instanceof TypeError || e.status === 0) return 'offline';
  if (e.name === 'AuthRetryableFetchError' && typeof e.status !== 'number') return 'offline';
  if (
    e.status === 429 ||
    e.code === 'over_request_rate_limit' ||
    e.code === 'over_email_send_rate_limit'
  )
    return 'rate-limited';
  // Supabase only says this after the password matched, so naming it enumerates nothing new.
  if (e.code === 'email_not_confirmed') return 'unconfirmed';
  if (e.code === 'invalid_credentials' || e.status === 400 || e.status === 422)
    return 'invalid-credentials';
  return 'server';
}

const SHARED: Record<Exclude<AuthFailureKind, 'invalid-credentials'>, string> = {
  // Reached after sign-up with a code that stopped working (used up or expired between the preview and
  // the submit), or with no code. Blames nobody, says what to do. Sign-in never produces it.
  'invite-required':
    "This invitation didn't work. It may have just been used or expired. Ask whoever invited you for a new link.",
  unconfirmed: 'Confirm your email first: open the link we sent you, then sign in.',
  'rate-limited': 'Too many attempts. Wait a minute, then try again.',
  offline: "You're offline. Reconnect to continue.",
  timeout: 'This is taking too long. Check your connection and try again.',
  server: 'Something went wrong on our side. Please try again.',
};

/** Wrong credentials keep the single non-enumerating sentence: never say which of the two was wrong. */
export function signInErrorMessage(error: unknown): string {
  const kind = classifyAuthError(error);
  if (kind === 'invite-required') return SHARED.server;
  return kind === 'invalid-credentials' ? 'Incorrect email or password.' : SHARED[kind];
}

/** Never says whether the address is registered; a server fault is not blamed on the email. */
export function signUpErrorMessage(error: unknown): string {
  const kind = classifyAuthError(error);
  return kind === 'invalid-credentials'
    ? 'Could not create your account. The email may already be in use.'
    : SHARED[kind];
}

/** How long a sign-in/up call may take before the form stops waiting. */
export const AUTH_TIMEOUT_MS = 20_000;

/** Rejects with an `AuthTimeoutError` when the call hangs, so the form never sits on "Signing in…" forever. */
export function withAuthTimeout<T>(promise: Promise<T>, ms: number = AUTH_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = setTimeout(() => {
      reject(Object.assign(new Error('The request timed out.'), { name: 'AuthTimeoutError' }));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(id);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(id);
        reject(error);
      },
    );
  });
}
