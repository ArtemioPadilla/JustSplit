import { del, keys } from 'idb-keyval';
import { ACTIVITY_SEEN_KEY_PREFIX } from './activity-seen';
import { INVITE_LOCAL_PREFIX } from './invite-local';
import { INVITE_STASH_KEY } from './invite-session';
import { REMINDER_KEY_PREFIX } from './reminder-cooldown';

/**
 * The one shared idb-keyval key every JustSplit route island passes to
 * `QueryProvider` (plan B5a, spec D3: "exactly one `QueryProvider` per page
 * ... with the single shared idbKey='justsplit:query'"), so a warm
 * navigation to any route reuses collections fetched on another.
 *
 * Lives in its own tiny module (plan B19) so `signOut()` can wipe the
 * persisted cache without loading the Query client chunk (TanStack core +
 * persister, ~40 kB), which is lazy on /auth/* and could fail to load after
 * the session is already gone. `@/lib/queryClient` re-exports both names.
 */
export const JUSTSPLIT_QUERY_IDB_KEY = 'justsplit:query';

/**
 * The persisted cache is stored per signed-in user (plan B21b): the query keys
 * carry no uid, so one shared key would hand the previous person's groups,
 * expenses and settlements to the next one after a session that ended without
 * sign-out (expired or revoked token, cleared storage).
 */
export function queryCacheKeyForUser(uid: string): string {
  return `${JUSTSPLIT_QUERY_IDB_KEY}:${uid}`;
}

/** The shared legacy key and every per-user key; nothing else under `justsplit:`. */
async function allQueryCacheKeys(): Promise<string[]> {
  const found = (await keys()).filter(
    (key): key is string =>
      typeof key === 'string' && key.startsWith(`${JUSTSPLIT_QUERY_IDB_KEY}:`),
  );
  return [JUSTSPLIT_QUERY_IDB_KEY, ...found];
}

/**
 * Clears the persisted Query cache from IndexedDB (ADR 0004 / ADR 0008: a
 * signed-out user's cached groups/expenses/settlements must not linger for
 * the next person to use this device). With no argument it removes the legacy
 * shared key and every per-user key; pass a key to remove just that one.
 * The in-memory `QueryClient` needs no explicit clearing, since the app is an
 * MPA and sign-out navigates to a fresh page.
 */
export async function clearPersistedQueryCache(idbKey?: string): Promise<void> {
  if (idbKey) {
    await del(idbKey);
    return;
  }
  const targets = await allQueryCacheKeys().catch(() => [JUSTSPLIT_QUERY_IDB_KEY]);
  await Promise.all(targets.map((key) => del(key)));
}

/** On sign-in: drops every copy except the signed-in user's own (a previous user's data left by a session that never signed out). */
export async function purgeOtherUsersQueryCache(uid: string): Promise<void> {
  const own = queryCacheKeyForUser(uid);
  const targets = (await allQueryCacheKeys()).filter((key) => key !== own);
  await Promise.all(targets.map((key) => del(key)));
}

/** Keys the auth library persists under (user id, email and display name in its logs). */
const AUTH_LOG_PREFIX = 'cybereco-auth-';
/** supabase-js's default session storage prefix (`src/lib/data/client.ts` sets no custom storageKey). */
const SUPABASE_SESSION_PREFIX = 'sb-';

function removeLocalStorageByPrefix(prefix: string): void {
  if (typeof localStorage === 'undefined') return;
  const targets: string[] = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (key?.startsWith(prefix)) targets.push(key);
  }
  targets.forEach((key) => localStorage.removeItem(key));
}

/** `@cyber-eco/auth` keeps logs and metrics in localStorage that name the user; they must not outlive the session. */
export function clearAuthLogTraces(): void {
  removeLocalStorageByPrefix(AUTH_LOG_PREFIX);
  // F1b: "You reminded <name> on <date>" notes name other people; they leave with the session (ADR 0019).
  removeLocalStorageByPrefix(REMINDER_KEY_PREFIX);
  // F6a: the "new since your last visit" marker is per user and per device; it leaves with the session (ADR 0019).
  removeLocalStorageByPrefix(ACTIVITY_SEEN_KEY_PREFIX);
  // F10b: who invited this user, and whether their invitation was claimed, name another person (ADR 0019).
  removeLocalStorageByPrefix(INVITE_LOCAL_PREFIX);
  try {
    // A sign-up code stashed for the confirmation round trip is a credential until it is spent.
    sessionStorage.removeItem(INVITE_STASH_KEY);
  } catch {
    // Storage unavailable: nothing was stashed.
  }
}

/** Removes the supabase-js session tokens locally, for a sign-out whose network call failed (offline). */
export function clearSupabaseSessionTokens(): void {
  removeLocalStorageByPrefix(SUPABASE_SESSION_PREFIX);
}
