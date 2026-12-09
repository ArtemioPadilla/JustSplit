// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  admin,
  anon,
  cast,
  confirmAndSignIn,
  inviteEmail,
  makeInvite,
  signUpWith,
  type Actor,
} from './fixtures';

/**
 * F10b (ADR 0032): `my_invites()` and `my_invite_quota()`, the two definer functions that let an inviter see
 * what happened to their own invitations without opening the redemptions table.
 *  - own rows only; `joined` is empty until the redeemer has CLAIMED and is the caller's accepted friend;
 *  - a removed friend is no longer named; the redemption e-mail never appears;
 *  - anon cannot execute either; the quota override is reflected and `left` never goes below 0.
 */
let I: Actor;
let O: Actor;
let done: () => Promise<void>;

beforeAll(async () => {
  const c = await cast();
  I = c.A;
  O = c.B;
  done = c.cleanup;
});
afterAll(async () => {
  await done();
});

type Mine = { id: string; uses: number; joined: { user_id: string; name: string }[] };
const mine = async (who: Actor) => {
  const res = await who.db.rpc('my_invites');
  expect(res.error, JSON.stringify(res.error)).toBeNull();
  return res.data as Mine[];
};
const quota = async (who: Actor) => {
  const res = await who.db.rpc('my_invite_quota');
  expect(res.error, JSON.stringify(res.error)).toBeNull();
  return res.data as { quota: number; live: number; left: number };
};

describe('my_invites', () => {
  it('returns the caller own rows and nobody else', async () => {
    const mineInv = await makeInvite(I);
    const theirs = await makeInvite(O);
    const ids = (await mine(I)).map((r) => r.id);
    expect(ids).toContain(mineInv.id);
    expect(ids).not.toContain(theirs.id);
    expect((await mine(O)).map((r) => r.id)).toContain(theirs.id);
  });

  it('joined is empty until the redeemer claims, then names the friend; the e-mail never shows', async () => {
    const inv = await makeInvite(I);
    const email = inviteEmail('joiner');
    const res = await signUpWith(email, inv.code);
    expect(res.error).toBeNull();
    const id = res.data.user!.id;
    await admin.from('profiles').upsert({ id, name: 'Nia Joiner', email });

    // Signed up, not confirmed: used, but nobody is named.
    let row = (await mine(I)).find((r) => r.id === inv.id)!;
    expect(row.uses).toBe(1);
    expect(row.joined).toEqual([]);

    // Confirmed but not yet claimed: still nobody.
    const db = await confirmAndSignIn(id, email);
    row = (await mine(I)).find((r) => r.id === inv.id)!;
    expect(row.joined).toEqual([]);

    // Claimed: friends, and the name comes from the profile.
    expect((await db.rpc('claim_app_invite')).error).toBeNull();
    row = (await mine(I)).find((r) => r.id === inv.id)!;
    expect(row.joined).toEqual([{ user_id: id, name: 'Nia Joiner' }]);
    expect(JSON.stringify(await mine(I))).not.toContain(email);

    // The ex-friend is no longer named, and the row is merely used again.
    await admin.from('friendships').delete().contains('users', [I.id, id]);
    row = (await mine(I)).find((r) => r.id === inv.id)!;
    expect(row.uses).toBe(1);
    expect(row.joined).toEqual([]);
  });

  it('an owner of another invitation cannot see who joined this one', async () => {
    const inv = await makeInvite(I);
    const email = inviteEmail('hidden');
    const res = await signUpWith(email, inv.code);
    const id = res.data.user!.id;
    const db = await confirmAndSignIn(id, email);
    await db.rpc('claim_app_invite');
    expect((await mine(O)).flatMap((r) => r.joined)).toEqual([]);
  });

  it('anon cannot execute it', async () => {
    const res = await anon().rpc('my_invites');
    expect(res.error).not.toBeNull();
    expect(res.data).toBeNull();
  });
});

describe('my_invite_quota', () => {
  it('is 5 by default and counts used and live invitations like the trigger does', async () => {
    const q0 = await quota(O);
    expect(q0.quota).toBe(5);
    const before = q0.live;
    await makeInvite(O);
    const q1 = await quota(O);
    expect(q1).toEqual({ quota: 5, live: before + 1, left: 5 - before - 1 });
    await makeInvite(null, { created_by: O.id, revoked_at: new Date().toISOString() });
    await makeInvite(null, {
      created_by: O.id,
      expires_at: new Date(Date.now() - 86_400_000).toISOString(),
    });
    expect((await quota(O)).live).toBe(before + 1);
  });

  it('reflects the owner override, and left never goes below 0', async () => {
    const { live } = await quota(O);
    await admin.from('invite_quotas').upsert({ user_id: O.id, quota: 1 });
    const q = await quota(O);
    expect(q.quota).toBe(1);
    expect(q.left).toBe(Math.max(0, 1 - live));
    expect(q.left).toBeGreaterThanOrEqual(0);
    await admin.from('invite_quotas').upsert({ user_id: O.id, quota: 1000 });
    expect((await quota(O)).left).toBe(1000 - live);
  });

  it('anon cannot execute it', async () => {
    const res = await anon().rpc('my_invite_quota');
    expect(res.error).not.toBeNull();
  });
});
