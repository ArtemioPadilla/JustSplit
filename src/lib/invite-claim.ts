import { FirstJoinStateSchema } from '@/schemas/invite';
import { claim } from '@/lib/data/repos/invites';
import { waitForSession } from '@/lib/data/client';
import { claimedKey, firstJoinKey } from './invite-local';

export { firstJoinKey };

/**
 * Claiming an invitation, once per user per device (F10b, spec F10 §3.4, §4.3).
 *
 * `claim_app_invite()` is idempotent on the server: it sets the redemption's `user_id` and creates the
 * accepted friendship with the inviter, once. The device remembers (a) that the server has answered for
 * this user, so the call is not repeated on every dashboard visit, and (b) who invited them, for the
 * one-time card. Both live in localStorage under `justsplit:invite-` and leave with the session
 * (`clearAuthLogTraces`, ADR 0019). The flag is a courtesy to the network; the server's idempotence is
 * what makes a lost flag harmless.
 */
export interface FirstJoin {
  inviterId: string;
  inviterName: string;
  /** F2b: set when the invitation was a group link; the card then offers the group, not a friendship. */
  groupId?: string;
  groupName?: string | null;
}

function readState(uid: string): (FirstJoin & { dismissed: boolean }) | null {
  try {
    const raw = localStorage.getItem(firstJoinKey(uid));
    if (!raw) return null;
    const parsed = FirstJoinStateSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage full or disabled: the card simply does not persist; claiming stays correct.
  }
}

/** The person to show the card for, or null (nothing to show, or already dismissed). */
export function readFirstJoin(uid: string): FirstJoin | null {
  const state = readState(uid);
  if (!state || state.dismissed) return null;
  return {
    inviterId: state.inviterId,
    inviterName: state.inviterName,
    ...(state.groupId ? { groupId: state.groupId, groupName: state.groupName ?? null } : {}),
  };
}

/** Hides the card for good (a dismissed state is kept, so a later claim does not bring it back). */
export function dismissFirstJoin(uid: string): void {
  const state = readState(uid);
  if (state) writeStorage(firstJoinKey(uid), JSON.stringify({ ...state, dismissed: true }));
}

const inFlight = new Map<string, Promise<FirstJoin | null>>();

/**
 * Claims once for this user. Never throws: a failure (offline, network, an old database) leaves the flag
 * unset, so the next visit tries again, and the person simply sees no card.
 */
export function claimInviteOnce(uid: string): Promise<FirstJoin | null> {
  let alreadyClaimed = false;
  try {
    alreadyClaimed = localStorage.getItem(claimedKey(uid)) !== null;
  } catch {
    // Treat unreadable storage as "not claimed": the server call is idempotent.
  }
  if (alreadyClaimed) return Promise.resolve(readFirstJoin(uid));

  const pending = inFlight.get(uid);
  if (pending) return pending;

  const run = (async (): Promise<FirstJoin | null> => {
    try {
      const result = await claim();
      writeStorage(claimedKey(uid), '1');
      // A group link joins a group and may have no inviter on record; the card still has something true to say.
      if ((result?.inviterId || result?.groupId) && !readState(uid)) {
        writeStorage(
          firstJoinKey(uid),
          JSON.stringify({
            inviterId: result.inviterId ?? '',
            inviterName: result.inviterName ?? 'your friend',
            dismissed: false,
            ...(result.groupId ? { groupId: result.groupId, groupName: result.groupName } : {}),
          }),
        );
      }
      return readFirstJoin(uid);
    } catch {
      return null;
    } finally {
      inFlight.delete(uid);
    }
  })();
  inFlight.set(uid, run);
  return run;
}

/** How long the callback waits for the claim before letting the person in anyway. */
const CLAIM_WAIT_MS = 4000;

/**
 * `/auth/callback/`: once the session exists, claim before navigating so the dashboard already knows who
 * invited them. Bounded and silent: signing in must never depend on it (the dashboard claims again).
 */
export async function claimInviteAfterSignIn(): Promise<void> {
  try {
    const { signedIn, userId } = await waitForSession();
    if (!signedIn || !userId) return;
    await Promise.race([
      claimInviteOnce(userId),
      new Promise<void>((resolve) => setTimeout(resolve, CLAIM_WAIT_MS)),
    ]);
  } catch {
    // Never in the way of getting in.
  }
}
