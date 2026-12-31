import { signInHrefFor, withBase } from '@/lib/href';

/**
 * A session that ended without the person asking (plan B21b): the access token
 * expired and the refresh token is gone or revoked, which "Sign out everywhere"
 * on another device makes an ordinary event. Every request then fails the same
 * way, and without central handling each screen showed its own generic error with
 * a Retry that could never work while the header still showed them signed in.
 * This module is the one place that notices and sends them back to sign in.
 *
 * No SDK import (only `src/lib/data/` may): errors are recognised by the fields
 * supabase-js and PostgREST put on them, or the message the data layer keeps.
 */

/** sessionStorage flag read once by the sign-in form to explain why the person is there. */
export const SESSION_EXPIRED_NOTICE_KEY = 'justsplit:auth:expired';

const EXPIRED_MESSAGE_RE =
  /jwt expired|refresh[_ ]token[_ ]not[_ ]found|invalid refresh token|refresh_token_already_used|session_not_found/i;

interface ErrorLike {
  status?: unknown;
  code?: unknown;
  message?: unknown;
}

export function isSessionExpiredError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const e = error as ErrorLike;
  if (
    e.status === 401 ||
    e.code === 'PGRST301' ||
    e.code === 'refresh_token_not_found' ||
    e.code === 'session_not_found'
  )
    return true;
  return typeof e.message === 'string' && EXPIRED_MESSAGE_RE.test(e.message);
}

/** True once after an expiry redirect; the notice must not reappear on a reload. */
export function consumeSessionExpiredNotice(): boolean {
  try {
    const flagged = sessionStorage.getItem(SESSION_EXPIRED_NOTICE_KEY) !== null;
    sessionStorage.removeItem(SESSION_EXPIRED_NOTICE_KEY);
    return flagged;
  } catch {
    return false;
  }
}

let inFlight: Promise<void> | null = null;

/** Test hook: the guard below is module state. */
export function resetSessionExpiryForTests(): void {
  inFlight = null;
}

/**
 * Signs this device out (wiping the cache; `signOut()` falls back to local tokens when the
 * server cannot be reached), leaves the notice, and redirects to sign-in carrying the current
 * page as `?next=`. Runs once however many requests fail at the same moment, and never on
 * an /auth/ page, where the person is already signing in.
 */
export function handleSessionExpired(): Promise<void> {
  if (inFlight) return inFlight;
  if (location.pathname.startsWith(withBase('/auth/'))) return Promise.resolve();
  inFlight = (async () => {
    try {
      sessionStorage.setItem(SESSION_EXPIRED_NOTICE_KEY, '1');
    } catch {
      // Storage unavailable: the redirect alone still gets them to sign in.
    }
    try {
      // Dynamic: only an expiry pays for the auth store and its SDK adapter.
      const { signOut } = await import('@/stores/auth');
      await signOut();
    } catch {
      // The redirect below matters more than a clean sign-out; the tokens are useless anyway.
    }
    location.replace(signInHrefFor(location.pathname, location.search));
  })();
  return inFlight;
}

/** For the places that see errors (query cache, mutation cache, live subscriptions). */
export function reportIfSessionExpired(error: unknown): void {
  if (isSessionExpiredError(error)) void handleSessionExpired();
}
