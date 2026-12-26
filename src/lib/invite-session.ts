import { extractHubInviteFromHash, isHubInviteCode, parseHubInviteCode } from '@/domain/hubInvite';
import { extractInviteFromHash, formatInviteCode } from '@/domain/inviteCode';

/**
 * The invitation code on its way through the sign-up page (F10b, spec F10 §3.1).
 *
 * The link is `/auth/signup/#invite=CODE`. A fragment is never sent to a server, so the code does not
 * reach any log. The page reads it once, keeps it in `sessionStorage` (same tab only: it survives a
 * reload and the confirmation round trip, and is gone when the tab closes) and removes it from the
 * address bar so it is not left in the history entry, a screenshot or a copied URL.
 *
 * No imports from the data layer: this is read by the sign-up page before any session exists, and a
 * page that only reads must not pay for the Supabase client.
 */
export const INVITE_STASH_KEY = 'justsplit:invite-code';

export function stashInviteCode(code: string): void {
  try {
    sessionStorage.setItem(INVITE_STASH_KEY, code);
  } catch {
    // Storage disabled (private mode): the code still works for this page view.
  }
}

export function readStashedInviteCode(): string | null {
  try {
    const stored = sessionStorage.getItem(INVITE_STASH_KEY);
    if (stored && isHubInviteCode(stored)) return parseHubInviteCode(stored) ? stored : null;
    return stored ? formatInviteCode(stored) || null : null;
  } catch {
    return null;
  }
}

export function clearStashedInviteCode(): void {
  try {
    sessionStorage.removeItem(INVITE_STASH_KEY);
  } catch {
    // Nothing to clear.
  }
}

/**
 * The code for this page view: the fragment if there is one (stashed, then stripped from the URL),
 * otherwise whatever an earlier view of this tab stashed, otherwise null.
 */
export function takeInviteFromLocation(): string | null {
  const fromHash =
    extractHubInviteFromHash(window.location.hash) ?? extractInviteFromHash(window.location.hash);
  if (fromHash) {
    stashInviteCode(fromHash);
    // replaceState, not a redirect: no new history entry and no request.
    window.history.replaceState(
      window.history.state,
      '',
      window.location.pathname + window.location.search,
    );
    return fromHash;
  }
  return readStashedInviteCode();
}
