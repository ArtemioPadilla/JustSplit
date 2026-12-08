// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { claim } = vi.hoisted(() => ({ claim: vi.fn() }));
vi.mock('@/lib/data/repos/invites', () => ({ claim }));

import { clearAuthLogTraces } from './query-cache-key';
import {
  claimInviteOnce,
  dismissFirstJoin,
  firstJoinKey,
  readFirstJoin,
} from './invite-claim';

/**
 * F10b (spec F10 §3.4, §4.3): `claim_app_invite()` is idempotent on the server; the device keeps a
 * per-user flag so it is called once per user per device, and remembers who invited them for the
 * one-time card. Everything here is per user and leaves with the session (`clearAuthLogTraces`).
 */
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  claim.mockReset();
});

describe('claimInviteOnce', () => {
  it('calls the server once per user, remembers the inviter and returns them', async () => {
    claim.mockResolvedValue({ inviterId: 'u-rosa', inviterName: 'Rosa', friended: true });
    expect(await claimInviteOnce('u1')).toEqual({ inviterId: 'u-rosa', inviterName: 'Rosa' });
    expect(await claimInviteOnce('u1')).toEqual({ inviterId: 'u-rosa', inviterName: 'Rosa' });
    expect(claim).toHaveBeenCalledTimes(1);
  });

  it('two callers at once share one call (callback + dashboard, StrictMode)', async () => {
    let finish!: (v: unknown) => void;
    claim.mockReturnValue(new Promise((r) => (finish = r)));
    const a = claimInviteOnce('u1');
    const b = claimInviteOnce('u1');
    finish({ inviterId: 'u-rosa', inviterName: 'Rosa', friended: true });
    expect(await a).toEqual(await b);
    expect(claim).toHaveBeenCalledTimes(1);
  });

  it('a user with nothing to claim gets null and is not asked again', async () => {
    claim.mockResolvedValue(null);
    expect(await claimInviteOnce('u1')).toBeNull();
    expect(await claimInviteOnce('u1')).toBeNull();
    expect(claim).toHaveBeenCalledTimes(1);
  });

  it('an owner invitation (no inviter) leaves no card', async () => {
    claim.mockResolvedValue({ inviterId: null, inviterName: null, friended: false });
    expect(await claimInviteOnce('u1')).toBeNull();
  });

  it('a failed call (offline, network) is not remembered: the next visit tries again', async () => {
    claim.mockRejectedValueOnce(new Error('offline'));
    expect(await claimInviteOnce('u1')).toBeNull();
    claim.mockResolvedValue({ inviterId: 'u-rosa', inviterName: 'Rosa', friended: true });
    expect(await claimInviteOnce('u1')).toEqual({ inviterId: 'u-rosa', inviterName: 'Rosa' });
    expect(claim).toHaveBeenCalledTimes(2);
  });

  it('is per user: another account on the device is asked on its own', async () => {
    claim.mockResolvedValue(null);
    await claimInviteOnce('u1');
    await claimInviteOnce('u2');
    expect(claim).toHaveBeenCalledTimes(2);
  });

  it('a second call that is not "friended" (already claimed elsewhere) still shows the card', async () => {
    claim.mockResolvedValue({ inviterId: 'u-rosa', inviterName: 'Rosa', friended: false });
    expect(await claimInviteOnce('u1')).toEqual({ inviterId: 'u-rosa', inviterName: 'Rosa' });
  });
});

describe('the first-join card state', () => {
  it('dismissing hides it for good, for that user only', async () => {
    claim.mockResolvedValue({ inviterId: 'u-rosa', inviterName: 'Rosa', friended: true });
    await claimInviteOnce('u1');
    expect(readFirstJoin('u1')).toEqual({ inviterId: 'u-rosa', inviterName: 'Rosa' });
    dismissFirstJoin('u1');
    expect(readFirstJoin('u1')).toBeNull();
    // A later claim for the same user (flag cleared, e.g. a new device session) does not resurrect it.
    expect(await claimInviteOnce('u1')).toBeNull();
  });

  it('ignores a corrupt stored value', () => {
    localStorage.setItem(firstJoinKey('u1'), '{not json');
    expect(readFirstJoin('u1')).toBeNull();
    localStorage.setItem(firstJoinKey('u1'), JSON.stringify({ inviterId: 5 }));
    expect(readFirstJoin('u1')).toBeNull();
  });

  it('clearAuthLogTraces (sign-out) removes the flag, the card state and the stashed code', async () => {
    claim.mockResolvedValue({ inviterId: 'u-rosa', inviterName: 'Rosa', friended: true });
    await claimInviteOnce('u1');
    sessionStorage.setItem('justsplit:invite-code', 'K7QM-2XRA-9FJD-TW4P');
    clearAuthLogTraces();
    expect(readFirstJoin('u1')).toBeNull();
    expect(Object.keys(localStorage).filter((k) => k.startsWith('justsplit:invite-'))).toEqual([]);
    expect(sessionStorage.getItem('justsplit:invite-code')).toBeNull();
  });
});
