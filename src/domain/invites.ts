/**
 * What an invitation row means to the person who made it (F10b, spec F10 §3.3).
 *
 * The creator can read only their own `app_invites` rows (RLS). They cannot see who redeemed one
 * (the redemptions table is closed to every client, ADR 0032), so a spent invitation is "used":
 * someone signed up with it, and they appear in Friends once they confirm their e-mail.
 */

export interface InviteLike {
  expiresAt: string;
  maxUses: number;
  uses: number;
  revokedAt: string | null;
  /** Redeemers who claimed and are still the creator's friends (`my_invites()`); absent on a fresh insert. */
  joined?: readonly { userId: string; name: string }[];
}

export type InviteStatus = 'waiting' | 'joined' | 'used' | 'expired' | 'turned-off';

const isSpent = (invite: InviteLike): boolean => invite.uses >= invite.maxUses;

export function inviteStatus(invite: InviteLike, now: Date): InviteStatus {
  if (isSpent(invite)) return invite.joined && invite.joined.length > 0 ? 'joined' : 'used';
  if (invite.revokedAt) return 'turned-off';
  if (new Date(invite.expiresAt).getTime() <= now.getTime()) return 'expired';
  return 'waiting';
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
