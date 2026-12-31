/**
 * Automatic sign-in with CyberEco on the hub backend (ADR 0034 §10): when a page needs a
 * signed-in person and nobody is signed in here, JustSplit goes to CyberEco straight away
 * instead of waiting for a click. If the person is already signed in at cybere.co, the hub
 * sends them back at once (JustSplit is a first-party app, so there is no code and no
 * consent screen), and they never see a sign-in step.
 *
 * Two cases keep the button instead:
 * - right after the person signed out here (otherwise their open cybere.co session would
 *   sign them straight back in), until they choose to sign in again;
 * - when an automatic try already ran in the last minute (a callback that failed, or a
 *   session that did not stick), so a problem never turns into a redirect loop.
 *
 * Both live in `sessionStorage`: one browser tab's visit, nothing kept on the device.
 */
const SIGNED_OUT_KEY = 'justsplit:cybereco:signed-out';
const ATTEMPT_KEY = 'justsplit:cybereco:auto-attempt';
const RETRY_AFTER_MS = 60_000;

function read(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch {
    // Storage unavailable: nothing to remember; the button still works.
  }
}

/** Whether this page load may go to CyberEco without a click. */
export function shouldAutoSignIn(now: number = Date.now()): boolean {
  if (read(SIGNED_OUT_KEY) !== null) return false;
  const last = Number(read(ATTEMPT_KEY));
  return !(Number.isFinite(last) && last > 0 && now - last < RETRY_AFTER_MS);
}

/** Call just before an automatic redirect to CyberEco. */
export function markAutoSignInAttempt(now: number = Date.now()): void {
  write(ATTEMPT_KEY, String(now));
}

/** Call after the person signs out here, so their cybere.co session does not sign them back in. */
export function markSignedOut(): void {
  write(SIGNED_OUT_KEY, '1');
}

/** Call when the person chooses to sign in (the button): automatic sign-in may run again later. */
export function clearSignedOut(): void {
  write(SIGNED_OUT_KEY, null);
}
