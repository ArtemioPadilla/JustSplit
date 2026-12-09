import { describe, expect, it } from 'vitest';
import { inviteStatus, type InviteLike } from './invites';

/**
 * F10b (spec F10 §3.3): what each invitation row means to its creator. The "N of M left" figure comes from the server (`my_invite_quota()`), never from a client count.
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

describe('joined (the creator can name the friend)', () => {
  const joined = [{ userId: 'u2', name: 'Rosa' }];
  it('used with a claimed, still-friend redeemer is joined', () => {
    expect(inviteStatus(row({ uses: 1, joined }), NOW)).toBe('joined');
  });
  it('used with nobody named (not confirmed yet, or no longer friends) stays used', () => {
    expect(inviteStatus(row({ uses: 1, joined: [] }), NOW)).toBe('used');
    expect(inviteStatus(row({ uses: 1 }), NOW)).toBe('used');
  });
  it('an unused invitation is never joined', () => {
    expect(inviteStatus(row({ joined }), NOW)).toBe('waiting');
  });
});
