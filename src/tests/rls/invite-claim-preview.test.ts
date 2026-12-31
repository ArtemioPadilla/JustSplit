// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  admin,
  allowed,
  anon,
  cast,
  confirmAndSignIn,
  createActor,
  denied,
  hashInviteCode,
  inviteEmail,
  makeInvite,
  signUpWith,
  sql,
  type Actor,
} from './fixtures';

/**
 * F10a (spec F10 §4.3-§4.5, §6; ADR 0032): `claim_app_invite()` (the accepted
 * friendship with the inviter, from the CONFIRMED e-mail only, idempotent),
 * `preview_app_invite(p_code)` (anon-callable, statuses, one `invalid` for
 * unknown and wrong codes, a global failure rate limit) and
 * `issue_owner_invite` (service role only, shows the code once).
 */
let I: Actor;
let done: () => Promise<void>;
const anonDb = anon();

beforeAll(async () => {
  const c = await cast();
  I = c.A;
  done = c.cleanup;
  await admin.from('invite_quotas').insert({ user_id: I.id, quota: 1000 });
  await admin.from('profiles').update({ name: 'Rosa Padilla' }).eq('id', I.id);
});
afterAll(async () => {
  await done();
});

type Claim = { inviter_id: string | null; inviter_name: string | null; friended: boolean } | null;
const claim = async (db: Actor['db']) => {
  const res = await db.rpc('claim_app_invite');
  expect(res.error, JSON.stringify(res.error)).toBeNull();
  return res.data as Claim;
};
const friendshipsOf = async (a: string, b: string) =>
  (await admin.from('friendships').select('*').contains('users', [a, b])).data ?? [];

/** Signs up through the real hook with a fresh invitation from `inviter`, then confirms and signs in. */
async function joinWith(inviter: Actor | null, label: string) {
  const inv = await makeInvite(inviter);
  const email = inviteEmail(label);
  const res = await signUpWith(email, inv.code);
  expect(res.error).toBeNull();
  const id = res.data.user!.id;
  const db = await confirmAndSignIn(id, email);
  return { inv, email, id, db };
}

describe('claim_app_invite', () => {
  it('after sign-up, friends the invitee with the inviter once and says so', async () => {
    const n = await joinWith(I, 'newbie');
    expect(await claim(n.db)).toEqual({
      inviter_id: I.id,
      inviter_name: 'Rosa Padilla',
      friended: true,
    });
    const rows = await friendshipsOf(I.id, n.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'accepted', requested_by: I.id });
    expect([...rows[0]!.users].sort()).toEqual([I.id, n.id].sort());
    const { data } = await admin
      .from('app_invite_redemptions')
      .select('user_id')
      .eq('invite_id', n.inv.id);
    expect(data).toEqual([{ user_id: n.id }]);
  });

  it('is idempotent: a second call creates nothing and still names the inviter', async () => {
    const n = await joinWith(I, 'again');
    expect((await claim(n.db))?.friended).toBe(true);
    expect(await claim(n.db)).toEqual({
      inviter_id: I.id,
      inviter_name: 'Rosa Padilla',
      friended: false,
    });
    expect(await friendshipsOf(I.id, n.id)).toHaveLength(1);
  });

  it('the invitee can then see the inviter as a friend, and the inviter sees the friendship', async () => {
    const n = await joinWith(I, 'visible');
    await claim(n.db);
    expect((await n.db.from('friendships').select('status')).data).toEqual([
      { status: 'accepted' },
    ]);
    expect(
      (await I.db.from('friendships').select('id').contains('users', [n.id])).data,
    ).toHaveLength(1);
  });

  it('does nothing for an e-mail that is not confirmed', async () => {
    const n = await joinWith(I, 'unconfirmed');
    // The session was issued while confirmed; un-confirming leaves the JWT valid.
    sql(`update auth.users set email_confirmed_at = null where id = '${n.id}'`);
    expect(await claim(n.db)).toBeNull();
    expect(await friendshipsOf(I.id, n.id)).toEqual([]);
    expect(
      (await admin.from('app_invite_redemptions').select('user_id').eq('invite_id', n.inv.id)).data,
    ).toEqual([{ user_id: null }]);
  });

  it('does nothing for a user with no redemption (an account made without an invitation)', async () => {
    const lone = await createActor('Lone');
    expect(await claim(lone.db)).toBeNull();
    expect(await friendshipsOf(I.id, lone.id)).toEqual([]);
  });

  it('trusts the confirmed auth e-mail, never the user-writable profile e-mail', async () => {
    const inv = await makeInvite(I);
    const victim = inviteEmail('victim');
    expect((await signUpWith(victim, inv.code)).error).toBeNull(); // redeemed for the victim's address
    const attacker = await createActor('Attacker');
    await attacker.db.from('profiles').update({ email: victim }).eq('id', attacker.id);
    expect(await claim(attacker.db)).toBeNull();
    expect(await friendshipsOf(I.id, attacker.id)).toEqual([]);
    expect(
      (await admin.from('app_invite_redemptions').select('user_id').eq('invite_id', inv.id)).data,
    ).toEqual([{ user_id: null }]);
  });

  it('an owner invitation claims the redemption but befriends nobody', async () => {
    const n = await joinWith(null, 'family');
    expect(await claim(n.db)).toEqual({ inviter_id: null, inviter_name: null, friended: false });
    expect((await n.db.from('friendships').select('id')).data).toEqual([]);
    expect(
      (await admin.from('app_invite_redemptions').select('user_id').eq('invite_id', n.inv.id)).data,
    ).toEqual([{ user_id: n.id }]);
  });

  it('keeps an existing friendship between the pair (any status) and adds none', async () => {
    const n = await joinWith(I, 'prior');
    const { error } = await admin.from('friendships').insert({
      id: crypto.randomUUID(),
      users: [n.id, I.id],
      status: 'pending',
      requested_by: n.id,
    });
    expect(error).toBeNull();
    expect((await claim(n.db))?.friended).toBe(false);
    const rows = await friendshipsOf(I.id, n.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe('pending');
  });

  it('removes the spent code from the user metadata (B21s), and leaves the rest alone', async () => {
    const n = await joinWith(I, 'scrub');
    const meta = () =>
      JSON.parse(
        sql(`select raw_user_meta_data::text from auth.users where id = '${n.id}'`)[0] ?? 'null',
      ) as Record<string, unknown>;
    expect(meta()).toHaveProperty('invite_code');
    await claim(n.db);
    expect(meta()).not.toHaveProperty('invite_code');
    expect(meta()).toHaveProperty('name', 'Newbie');
    // Idempotent: a second claim with nothing to scrub still succeeds.
    expect(await claim(n.db)).toMatchObject({ inviter_id: I.id, friended: false });
  });

  it('scrubs the code even when the claim finds nothing (allowlisted sign-up that carried a code), and only the caller', async () => {
    const lone = await createActor('LoneWithCode');
    const bystander = await createActor('Bystander');
    const hasCode = (id: string) =>
      sql(`select raw_user_meta_data ? 'invite_code' from auth.users where id = '${id}'`);
    for (const id of [lone.id, bystander.id]) {
      sql(
        `update auth.users set raw_user_meta_data = coalesce(raw_user_meta_data, '{}') || '{"invite_code":"ABCD-EFGH-JKMN-PQRS"}' where id = '${id}'`,
      );
    }
    expect(await claim(lone.db)).toBeNull();
    expect(hasCode(lone.id)).toEqual(['f']);
    expect(hasCode(bystander.id)).toEqual(['t']);
  });

  it('anon cannot call it', async () => {
    denied(await anonDb.rpc('claim_app_invite'));
  });
});

type Preview = {
  status: string;
  inviter_name?: string;
  locked?: boolean;
  masked_email?: string | null;
  expires_at?: string;
};
const preview = async (code: unknown, db = anonDb) => {
  const res = await db.rpc('preview_app_invite', { p_code: code as string });
  expect(res.error, JSON.stringify(res.error)).toBeNull();
  return res.data as Preview;
};

describe('preview_app_invite', () => {
  beforeEach(async () => {
    // The failure limit is global, so every case starts from an empty counter.
    await admin.from('invite_preview_attempts').delete().gte('at', '2000-01-01');
  });

  it('anon sees ok, the inviter’s name, whether it is locked, and the expiry', async () => {
    const inv = await makeInvite(I);
    const got = await preview(inv.code);
    expect(got).toMatchObject({ status: 'ok', inviter_name: 'Rosa Padilla', locked: false });
    expect(got.masked_email).toBeNull();
    expect(Date.parse(got.expires_at!)).toBeGreaterThan(Date.now());
    expect(await preview(inv.code, I.db)).toEqual(got);
  });

  it('an owner invitation shows "A JustSplit member"', async () => {
    const inv = await makeInvite(null);
    expect((await preview(inv.code)).inviter_name).toBe('A JustSplit member');
  });

  it('a nameless inviter falls back to the same words', async () => {
    const nameless = await createActor('Nameless');
    await admin.from('profiles').update({ name: '' }).eq('id', nameless.id);
    const inv = await makeInvite(nameless);
    expect((await preview(inv.code)).inviter_name).toBe('A JustSplit member');
  });

  it('a locked invitation shows only a masked address', async () => {
    const inv = await makeInvite(I, { locked_email: 'rosa.padilla@gmail.com' });
    const got = await preview(inv.code);
    expect(got).toMatchObject({ status: 'ok', locked: true, masked_email: 'r***@gmail.com' });
    expect(JSON.stringify(got)).not.toContain('padilla');
  });

  it('normalises what was typed', async () => {
    const inv = await makeInvite(I);
    const typed = ` ${inv.code.toLowerCase().replaceAll('-', ' ')} `;
    expect((await preview(typed)).status).toBe('ok');
  });

  it.each([
    ['revoked', { revoked_at: new Date().toISOString() }],
    ['expired', { expires_at: new Date(Date.now() - 1000).toISOString() }],
    ['used_up', { uses: 1 }],
  ])('reports %s for a real code', async (status, over) => {
    const inv = await makeInvite(null);
    await admin.from('app_invites').update(over).eq('id', inv.id);
    expect((await preview(inv.code)).status).toBe(status);
  });

  it('unknown, wrong and malformed codes are all the same bare `invalid`', async () => {
    const real = await makeInvite(I);
    const wrong = real.code.slice(0, -1) + (real.code.endsWith('0') ? '2' : '0');
    for (const code of ['ZZZZ-ZZZZ-ZZZZ-ZZZZ', wrong, '', 'x', null]) {
      expect(await preview(code)).toEqual({ status: 'invalid' });
    }
  });

  it('records failures only, as a hash prefix, never the code', async () => {
    const real = await makeInvite(I);
    await preview(real.code);
    expect(sql(`select count(*) from invite_preview_attempts`)).toEqual(['0']);
    await preview('ZZZZ-ZZZZ-ZZZZ-ZZZZ');
    const rows = sql(`select hash_prefix from invite_preview_attempts`);
    expect(rows).toEqual([hashInviteCode('ZZZZ-ZZZZ-ZZZZ-ZZZZ').slice(0, 8)]);
  });

  it('after 60 failures in a minute every preview is `invalid` (even a real code); the window slides', async () => {
    const real = await makeInvite(I);
    allowed(
      await admin
        .from('invite_preview_attempts')
        .insert(Array.from({ length: 60 }, () => ({ hash_prefix: 'deadbeef' }))),
    );
    expect(await preview(real.code)).toEqual({ status: 'invalid' });
    expect(await preview(real.code, I.db)).toEqual({ status: 'invalid' });
    // A limited call is not recorded: hammering does not extend the block.
    expect(sql(`select count(*) from invite_preview_attempts`)).toEqual(['60']);
    await admin
      .from('invite_preview_attempts')
      .update({ at: new Date(Date.now() - 2 * 60_000).toISOString() })
      .gte('at', '2000-01-01');
    expect((await preview(real.code)).status).toBe('ok');
  });

  it('59 recent failures still let a real code through', async () => {
    const real = await makeInvite(I);
    await admin
      .from('invite_preview_attempts')
      .insert(Array.from({ length: 59 }, () => ({ hash_prefix: 'deadbeef' })));
    expect((await preview(real.code)).status).toBe('ok');
  });

  it('old failures are pruned as new ones arrive', async () => {
    await admin
      .from('invite_preview_attempts')
      .insert({ hash_prefix: 'old', at: new Date(Date.now() - 3 * 3_600_000).toISOString() });
    await preview('ZZZZ-ZZZZ-ZZZZ-ZZZZ');
    expect(sql(`select count(*) from invite_preview_attempts where hash_prefix = 'old'`)).toEqual([
      '0',
    ]);
  });
});

describe('issue_owner_invite', () => {
  it('service role gets the code once; only its hash is stored', async () => {
    const res = await admin.rpc('issue_owner_invite', {
      label: 'Abuela',
      locked_email: 'Abuela@Mail.TEST',
    });
    expect(res.error, JSON.stringify(res.error)).toBeNull();
    const code = res.data as string;
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
    const { data } = await admin
      .from('app_invites')
      .select('id, created_by, label, locked_email, max_uses, uses, code_hash')
      .eq('code_hash', hashInviteCode(code));
    expect(data).toEqual([
      expect.objectContaining({
        created_by: null,
        label: 'Abuela',
        locked_email: 'abuela@mail.test',
        max_uses: 1,
        uses: 0,
      }),
    ]);
    expect(JSON.stringify(data)).not.toContain(code);
    expect((await preview(code)).status).toBe('ok');
    await admin.from('app_invites').delete().eq('id', data![0]!.id);
  });

  it('works without a label or a locked address, and codes differ', async () => {
    const a = (await admin.rpc('issue_owner_invite', { label: null, locked_email: null }))
      .data as string;
    const b = (await admin.rpc('issue_owner_invite', { label: null, locked_email: null }))
      .data as string;
    expect(a).not.toBe(b);
    await admin
      .from('app_invites')
      .delete()
      .in('code_hash', [hashInviteCode(a), hashInviteCode(b)]);
  });

  it('is not callable by authenticated or anon', async () => {
    const I2 = I.db;
    denied(await I2.rpc('issue_owner_invite', { label: 'x', locked_email: null }));
    denied(await anonDb.rpc('issue_owner_invite', { label: 'x', locked_email: null }));
  });
});

describe('function privileges', () => {
  const can = (role: string, fn: string) =>
    sql(`select has_function_privilege('${role}', '${fn}'::regprocedure, 'execute')::text`)[0];

  it.each([
    ['preview_app_invite(text)', { anon: 'true', authenticated: 'true', service_role: 'true' }],
    ['claim_app_invite()', { anon: 'false', authenticated: 'true', service_role: 'true' }],
    [
      'issue_owner_invite(text, text)',
      { anon: 'false', authenticated: 'false', service_role: 'true' },
    ],
  ])('%s', (fn, expected) => {
    for (const [role, ok] of Object.entries(expected)) {
      expect(`${role}=${can(role, `public.${fn}`)}`).toBe(`${role}=${ok}`);
    }
  });

  it('the internal helpers are not executable by any API role', () => {
    for (const fn of [
      'normalize_invite_code(text)',
      'invite_code_hash(text)',
      'app_invites_quota()',
      'guard_app_invites()',
    ]) {
      for (const role of ['anon', 'authenticated', 'service_role']) {
        expect(`${fn} ${role}=${can(role, `public.${fn}`)}`).toBe(`${fn} ${role}=false`);
      }
    }
  });
});
