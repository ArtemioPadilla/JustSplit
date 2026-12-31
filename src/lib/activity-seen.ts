/**
 * The device-local "new since your last visit" marker for `/activity` (F6a, spec F6 §3 and §5).
 *
 * One ISO timestamp per user under `justsplit:activity:lastSeen:<uid>`: entries newer than it get a quiet dot and
 * a "New" divider, and opening the page moves it forward. It is per device and never synced, so updating it is a
 * local preference and not a data-layer write: it works offline (ADR 0015). It records WHEN the feed was last
 * opened on this device, never what was read, by whom, or for how long (spec §7 item 6).
 * `clearAuthLogTraces()` removes the whole prefix on sign-out and "Reset local data" (ADR 0019).
 *
 * Every storage touch is in try/catch: private browsing or a full quota must never break the page.
 */
export const ACTIVITY_SEEN_KEY_PREFIX = 'justsplit:activity:lastSeen:';

export function activitySeenKey(uid: string): string {
  return `${ACTIVITY_SEEN_KEY_PREFIX}${uid}`;
}

/** The stored marker (an ISO timestamp) or `null` on a first visit, unreadable storage or a garbled value. */
export function readActivityLastSeen(uid: string): string | null {
  try {
    const stored = localStorage.getItem(activitySeenKey(uid));
    return stored !== null && !Number.isNaN(Date.parse(stored)) ? stored : null;
  } catch {
    return null;
  }
}

export function markActivitySeen(uid: string, at: Date): void {
  try {
    localStorage.setItem(activitySeenKey(uid), at.toISOString());
  } catch {
    // Storage unavailable: the marker is a courtesy, never a requirement.
  }
}
