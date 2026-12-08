/**
 * What an invitation row means to the person who made it (F10b, spec F10 §3.3).
 *
 * The creator can read only their own `app_invites` rows (RLS). They cannot see who redeemed one
 * (the redemptions table is closed to every client, ADR 0032), so a spent invitation is "used":
 * someone signed up with it, and they appear in Friends once they confirm their e-mail.
 */

/** The server's default (`app_invites_quota`, `coalesce(invite_quotas.quota, 5)`); the owner can raise it per person. */
export const INVITE_DEFAULT_QUOTA = 5;

export interface InviteLike {
  expiresAt: string;
  maxUses: number;
  uses: number;
  revokedAt: string | null;
}

export type InviteStatus = 'waiting' | 'used' | 'expired' | 'turned-off';

const isSpent = (invite: InviteLike): boolean => invite.uses >= invite.maxUses;

export function inviteStatus(invite: InviteLike, now: Date): InviteStatus {
  if (isSpent(invite)) return 'used';
  if (invite.revokedAt) return 'turned-off';
  if (new Date(invite.expiresAt).getTime() <= now.getTime()) return 'expired';
  return 'waiting';
}

/** The server's definition of "live": used at least once, or unrevoked and unexpired. */
function isLive(invite: InviteLike, now: Date): boolean {
  return (
    invite.uses > 0 ||
    (invite.revokedAt === null && new Date(invite.expiresAt).getTime() > now.getTime())
  );
}

export function liveInviteCount(invites: readonly InviteLike[], now: Date): number {
  return invites.filter((invite) => isLive(invite, now)).length;
}

export function invitesLeft(invites: readonly InviteLike[], now: Date): number {
  return Math.max(0, INVITE_DEFAULT_QUOTA - liveInviteCount(invites, now));
}

/** "22 Dec", with the year when it is not this year. */
export function formatInviteDay(iso: string, now: Date): string {
  const date = new Date(iso);
  // en-GB writes "22 Dec" (day first), the order the copy uses everywhere.
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' as const }),
  }).format(date);
}
