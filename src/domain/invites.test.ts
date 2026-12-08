import { describe, expect, it } from 'vitest';
import {
  INVITE_DEFAULT_QUOTA,
  inviteStatus,
  invitesLeft,
  liveInviteCount,
  type InviteLike,
} from './invites';

/**
 * F10b (spec F10 §3.3): what each invitation row means to its creator, and the honest "N of 5 left"
 * (the server counts used invitations, plus unrevoked unexpired ones).
 */
const NOW = new Date('2026-12-10T12:00:00Z');
const row = (over: Partial<InviteLike> = {}): InviteLike => ({
  expiresAt: '2026-12-22T12:00:00Z',
  maxUses: 1,
  uses: 0,
  revokedAt: null,
  ...over,
});

describe('inviteStatus', () => {
  it('waiting: unused, unexpired, not turned off', () => {
    expect(inviteStatus(row(), NOW)).toBe('waiting');
  });
  it('used: every use spent (they joined, or still have to confirm their email)', () => {
    expect(inviteStatus(row({ uses: 1 }), NOW)).toBe('used');
  });
  it('expired: unused and past its date', () => {
    expect(inviteStatus(row({ expiresAt: '2026-12-01T00:00:00Z' }), NOW)).toBe('expired');
  });
  it('turned off beats expired for an unused invitation', () => {
    expect(inviteStatus(row({ revokedAt: '2026-12-09T00:00:00Z' }), NOW)).toBe('turned-off');
    expect(
      inviteStatus(
        row({ revokedAt: '2026-12-09T00:00:00Z', expiresAt: '2026-12-01T00:00:00Z' }),
        NOW,
      ),
    ).toBe('turned-off');
  });
  it('a spent invitation stays used even if its date passed afterwards', () => {
    expect(inviteStatus(row({ uses: 1, expiresAt: '2026-12-01T00:00:00Z' }), NOW)).toBe('used');
  });
});

describe('quota arithmetic', () => {
  it('counts used invitations and unrevoked, unexpired ones as live', () => {
    const rows = [
      row({ uses: 1 }),
      row(),
      row({ revokedAt: '2026-12-09T00:00:00Z' }),
      row({ expiresAt: '2026-12-01T00:00:00Z' }),
    ];
    expect(liveInviteCount(rows, NOW)).toBe(2);
    expect(invitesLeft(rows, NOW)).toBe(INVITE_DEFAULT_QUOTA - 2);
  });
  it('the default quota is 5 and never goes negative', () => {
    expect(INVITE_DEFAULT_QUOTA).toBe(5);
    expect(
      invitesLeft(
        Array.from({ length: 7 }, () => row()),
        NOW,
      ),
    ).toBe(0);
  });
});
