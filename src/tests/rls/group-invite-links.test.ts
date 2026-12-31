// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  admin,
  anon,
  befriend,
  confirmAndSignIn,
  createActor,
  denied,
  groupRow,
  hashInviteCode,
  inviteEmail,
  makeInvite,
  newInviteCode,
  seed,
  signUpWith,
  sql,
  truth,
  uuid,
  cleanup,
  type Actor,
} from './fixtures';

/**
 * F2a (ADR 0023, spec F2 as amended 2026-12-09): a group invite link is an `app_invites` row with a
 * `group_id`. The same code that lets a newcomer through the invite-only sign-up gate (ADR 0032) adds
 * them to the group at their first claim; a signed-in member joins with `join_group_with_invite(code)`.
 * Only a group admin mints or turns off a group link. The join adds the caller as a plain member and
 * nothing else: no admin role, no friendship, no expense.
 */
let Ana: Actor; // group admin
let Beto: Actor; // plain member of the group
let Cami: Actor; // signed-in stranger who will join by link
let Dani: Actor; // another stranger
let gid: string;
const anonDb = anon();

const group = async () => (await truth('expense_groups', gid)) as Record<string, any>;

beforeAll(async () => {
  Ana = await createActor('Ana');
  Beto = await createActor('Beto');
  Cami = await createActor('Cami');
  Dani = await createActor('Dani');
  await befriend(Ana, Beto);
  await admin.from('invite_quotas').insert({ user_id: Ana.id, quota: 1000 });
  await admin.from('profiles').update({ name: 'Cami Ruiz' }).eq('id', Cami.id);
  const row = await seed('expense_groups', groupRow(Ana, [Beto], { name: 'Lisbon trip' }));
  gid = row.id as string;
});
afterAll(async () => {
  await cleanup();
});

/** A group link minted by `by` through the member's own client (the policy decides). */
async function mintGroupLink(by: Actor, over: Record<string, unknown> = {}) {
  const code = newInviteCode();
  const id = uuid();
  const res = await by.db.from('app_invites').insert({
    id,
    code_hash: hashInviteCode(code),
    created_by: by.id,
    group_id: gid,
    max_uses: 10,
    ...over,
  });
  return { id, code, res };
}

const join = async (db: Actor['db'], code: string) => {
  const res = await db.rpc('join_group_with_invite', { p_code: code });
  expect(res.error, JSON.stringify(res.error)).toBeNull();
  return res.data as { status: string; group_id?: string; group_name?: string };
};

describe('minting a group link', () => {
  it('a group admin can mint one with up to 50 uses', async () => {
    const { res } = await mintGroupLink(Ana, { max_uses: 50 });
    expect(res.error).toBeNull();
  });

  it('a plain member cannot', async () => {
    const { res } = await mintGroupLink(Beto);
    denied(res);
  });

  it('a stranger cannot', async () => {
    const { res } = await mintGroupLink(Dani);
    denied(res);
  });

  it('more than 50 uses, a locked address, or a used/revoked row is refused', async () => {
    denied((await mintGroupLink(Ana, { max_uses: 51 })).res);
    denied((await mintGroupLink(Ana, { locked_email: 'x@rls.test' })).res);
    denied((await mintGroupLink(Ana, { uses: 1 })).res);
    denied((await mintGroupLink(Ana, { revoked_at: new Date().toISOString() })).res);
  });

  it('a plain (non-group) invitation is still single-use', async () => {
    const res = await Ana.db.from('app_invites').insert({
      id: uuid(),
      code_hash: hashInviteCode(newInviteCode()),
      created_by: Ana.id,
      max_uses: 2,
    });
    denied(res);
  });

  it('group_id cannot be changed after minting', async () => {
    const { id } = await mintGroupLink(Ana);
    const other = await seed('expense_groups', groupRow(Ana, [], { name: 'Other' }));
    denied(await Ana.db.from('app_invites').update({ group_id: other.id }).eq('id', id));
  });
});

describe('who sees and turns off a group link', () => {
  it('another admin of the group sees it and can turn it off; a plain member cannot see it', async () => {
    const coAdmin = await createActor('CoAdmin');
    await befriend(Ana, coAdmin);
    sql(
      `update public.expense_groups set member_ids = member_ids || '${coAdmin.id}'::text, admin_ids = admin_ids || '${coAdmin.id}'::text,
         members = members || '[{"userId":"${coAdmin.id}","displayName":"Co","role":"admin","joinedAt":"2026-12-09T00:00:00Z"}]'::jsonb
       where id = '${gid}'`,
    );
    const { id } = await mintGroupLink(Ana);
    expect((await coAdmin.db.from('app_invites').select('id').eq('id', id)).data).toEqual([{ id }]);
    expect((await Beto.db.from('app_invites').select('id').eq('id', id)).data).toEqual([]);
    expect(
      (
        await coAdmin.db
          .from('app_invites')
          .update({ revoked_at: new Date().toISOString() })
          .eq('id', id)
          .select('id')
      ).data,
    ).toEqual([{ id }]);
    expect((await truth('app_invites', id))?.revoked_at).not.toBeNull();
  });
});

describe('preview_app_invite on a group link', () => {
  it('names the group and its size, never its members', async () => {
    const { code } = await mintGroupLink(Ana);
    const { data, error } = await anonDb.rpc('preview_app_invite', { p_code: code });
    expect(error).toBeNull();
    expect(data).toMatchObject({ status: 'ok', kind: 'group', group_name: 'Lisbon trip' });
    expect(typeof data.member_count).toBe('number');
    expect(JSON.stringify(data)).not.toContain(Beto.id);
  });

  it('a plain invitation previews as kind app', async () => {
    const inv = await makeInvite(Ana);
    const { data } = await anonDb.rpc('preview_app_invite', { p_code: inv.code });
    expect(data).toMatchObject({ status: 'ok', kind: 'app' });
    expect(data.group_name ?? null).toBeNull();
  });
});

describe('join_group_with_invite (signed-in member)', () => {
  it('adds the caller as a plain member and records who invited them', async () => {
    const { id, code } = await mintGroupLink(Ana);
    expect(await join(Cami.db, code)).toMatchObject({
      status: 'joined',
      group_id: gid,
      group_name: 'Lisbon trip',
    });
    const g = await group();
    expect(g.member_ids).toContain(Cami.id);
    expect(g.admin_ids).not.toContain(Cami.id);
    const entry = (g.members as any[]).find((m) => m.userId === Cami.id);
    expect(entry).toMatchObject({ role: 'member', displayName: 'Cami Ruiz', invitedBy: Ana.id });
    expect((await truth('app_invites', id))?.uses).toBe(1);
  });

  it('creates no friendship between the joiner and anyone', async () => {
    const rows = (await admin.from('friendships').select('id').contains('users', [Cami.id])).data;
    expect(rows).toEqual([]);
  });

  it('the joiner can then read the group', async () => {
    expect((await Cami.db.from('expense_groups').select('id').eq('id', gid)).data).toEqual([
      { id: gid },
    ]);
  });

  it('says already_member and spends nothing for a member', async () => {
    const { id, code } = await mintGroupLink(Ana);
    expect(await join(Beto.db, code)).toMatchObject({ status: 'already_member', group_id: gid });
    expect((await truth('app_invites', id))?.uses).toBe(0);
  });

  it('refuses expired, revoked and used-up links with their own status', async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const expired = await makeInvite(null, { group_id: gid, max_uses: 5, expires_at: past });
    const revoked = await makeInvite(null, { group_id: gid, max_uses: 5, revoked_at: past });
    const spent = await makeInvite(null, { group_id: gid, max_uses: 1, uses: 1 });
    expect((await join(Dani.db, expired.code)).status).toBe('expired');
    expect((await join(Dani.db, revoked.code)).status).toBe('revoked');
    expect((await join(Dani.db, spent.code)).status).toBe('used_up');
    expect((await group()).member_ids).not.toContain(Dani.id);
  });

  it('an unknown code and a plain (non-group) code are both just invalid', async () => {
    expect((await join(Dani.db, newInviteCode())).status).toBe('invalid');
    const plain = await makeInvite(Ana);
    expect((await join(Dani.db, plain.code)).status).toBe('invalid');
    expect((await truth('app_invites', plain.id))?.uses).toBe(0);
  });

  it('refuses a full group (50 members)', async () => {
    const full = await seed('expense_groups', groupRow(Ana, [], { name: 'Full' }));
    const filler = Array.from({ length: 49 }, () => uuid());
    sql(
      `update public.expense_groups set member_ids = member_ids || '{${filler.join(',')}}'::text[],
         members = members || (select jsonb_agg(jsonb_build_object('userId', f, 'displayName', 'X', 'role', 'member', 'joinedAt', '2026-12-09T00:00:00Z')) from unnest('{${filler.join(',')}}'::text[]) f)
       where id = '${full.id}'`,
    );
    const inv = await makeInvite(null, { group_id: full.id, max_uses: 5 });
    expect((await join(Dani.db, inv.code)).status).toBe('group_full');
    expect((await truth('app_invites', inv.id))?.uses).toBe(0);
    await admin.from('expense_groups').delete().eq('id', full.id);
  });

  it('anon cannot call it', async () => {
    denied(await anonDb.rpc('join_group_with_invite', { p_code: newInviteCode() }));
  });

  it('rate-limits a caller past 30 failed attempts an hour', async () => {
    const guesser = await createActor('Guesser');
    for (let i = 0; i < 30; i++) {
      expect((await join(guesser.db, newInviteCode())).status).toBe('invalid');
    }
    const { code } = await mintGroupLink(Ana);
    expect((await join(guesser.db, code)).status).toBe('rate_limited');
    expect((await group()).member_ids).not.toContain(guesser.id);
  });
});

describe('the guard still holds outside the function', () => {
  it('a stranger cannot add themselves to the group with a direct update', async () => {
    const res = await Dani.db
      .from('expense_groups')
      .update({ member_ids: [...(await group()).member_ids, Dani.id] })
      .eq('id', gid)
      .select('id');
    expect(res.data ?? []).toEqual([]);
    expect((await group()).member_ids).not.toContain(Dani.id);
  });

  it('a plain member cannot add a stranger even with the invite flag set by hand', async () => {
    // PostgREST exposes no way to set a GUC; this proves the guard also checks WHO is added.
    const g = await group();
    let message = '';
    try {
      sql(
        `begin;
         select set_config('request.jwt.claims', '{"sub":"${Beto.id}","role":"authenticated"}', true);
         select set_config('justsplit.invite_join', '${gid}:${Beto.id}', true);
         set local role authenticated;
         update public.expense_groups set member_ids = member_ids || '${Dani.id}'::text,
           members = members || '[{"userId":"${Dani.id}","displayName":"D","role":"member","joinedAt":"2026-12-09T00:00:00Z"}]'::jsonb
          where id = '${gid}';
         commit;`,
      );
    } catch (error) {
      message = String(error);
    }
    expect(message).toMatch(/an invitation may only add the caller as a plain member/);
    expect((await group()).member_ids).toEqual(g.member_ids);
  });
});

describe('sign-up through a group link', () => {
  it('lets the newcomer through the gate, then the first claim adds them to the group (no friendship)', async () => {
    const { id, code } = await mintGroupLink(Ana);
    const email = inviteEmail('groupjoin');
    const res = await signUpWith(email, code);
    expect(res.error).toBeNull();
    const newId = res.data.user!.id;
    expect((await truth('app_invites', id))?.uses).toBe(1);
    const db = await confirmAndSignIn(newId, email);
    const claimed = await db.rpc('claim_app_invite');
    expect(claimed.error).toBeNull();
    expect(claimed.data).toMatchObject({
      inviter_id: Ana.id,
      friended: false,
      group_id: gid,
      group_name: 'Lisbon trip',
    });
    const g = await group();
    expect(g.member_ids).toContain(newId);
    expect(g.admin_ids).not.toContain(newId);
    expect((await admin.from('friendships').select('id').contains('users', [newId])).data).toEqual(
      [],
    );
    // Joining again with the same code (the /join/ page after sign-up) spends nothing more.
    expect((await db.rpc('join_group_with_invite', { p_code: code })).data).toMatchObject({
      status: 'already_member',
    });
    expect((await truth('app_invites', id))?.uses).toBe(1);
    await admin.auth.admin.deleteUser(newId);
  });

  it('the inviter lists who joined through their group link (co-members, not friends)', async () => {
    const { id, code } = await mintGroupLink(Ana, { label: 'Lisbon link' });
    const eve = await createActor('Eve');
    await join(eve.db, code);
    const { data } = await Ana.db.rpc('my_invites');
    const row = (data as any[]).find((r) => r.id === id);
    expect(row).toMatchObject({ group_id: gid, group_name: 'Lisbon trip' });
    expect(row.joined).toEqual([{ user_id: eve.id, name: 'Eve' }]);
  });
});
