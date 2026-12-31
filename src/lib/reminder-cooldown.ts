/**
 * The device-local "You reminded Beto on 26 Nov" note (F1b, spec §3.5).
 *
 * After a person shares a reminder, this device remembers the DATE (never a time, never the
 * message) under `justsplit:reminded:<scope>:<debtor uid>`. For 7 days the dialog says so. It
 * informs and never blocks: the sender stays in control, and an over-eager second reminder is
 * visible to its sender before it is sent. It is per device and never synced (the help page says
 * so). `clearAuthLogTraces()` removes the whole prefix on sign-out and "Reset local data"
 * (ADR 0019: nothing of one person survives on a shared device for the next).
 *
 * Every storage touch is in try/catch: private browsing or a full quota must never break sharing.
 */
export const REMINDER_COOLDOWN_DAYS = 7;
export const REMINDER_KEY_PREFIX = 'justsplit:reminded:';

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

export function reminderKey(scopeKey: string, debtorUid: string): string {
  return `${REMINDER_KEY_PREFIX}${scopeKey}:${debtorUid}`;
}

/** `YYYY-MM-DD` in the device's own calendar. */
function localDate(now: Date): string {
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${mm}-${dd}`;
}

export function markReminded(scopeKey: string, debtorUid: string, now: Date = new Date()): void {
  try {
    localStorage.setItem(reminderKey(scopeKey, debtorUid), localDate(now));
  } catch {
    // Storage unavailable: the note is a courtesy, never a requirement.
  }
}

/** The stored date while it is less than 7 calendar days old, else `null`. */
export function readRemindedOn(
  scopeKey: string,
  debtorUid: string,
  now: Date = new Date(),
): string | null {
  let stored: string | null;
  try {
    stored = localStorage.getItem(reminderKey(scopeKey, debtorUid));
  } catch {
    return null;
  }
  const match = stored === null ? null : DATE_ONLY.exec(stored);
  if (!match) return null;
  const then = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((today.getTime() - then.getTime()) / 86_400_000);
  return days >= 0 && days < REMINDER_COOLDOWN_DAYS ? (stored as string) : null;
}
