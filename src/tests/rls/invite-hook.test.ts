// @vitest-environment node
import { afterAll, describe, expect, it } from 'vitest';
import {
  admin,
  allowlist,
  anon,
  authUsersWith,
  cleanup,
  hashInviteCode,
  inviteEmail,
  makeInvite,
  signUpWith,
  sql,
  truth,
} from './fixtures';

/**
 * F10a (spec F10 §4.2, §6; ADR 0032): the Before User Created hook is the
 * gate. Every case drives the REAL `auth.signUp` endpoint of the local GoTrue
 * (anon key), never the function directly, so a mis-wired hook (config.toml,
 * grants, the event shape) fails here. A rejected sign-up is HTTP 403 with
 * the message `invite_required` and leaves no auth user behind.
 */
afterAll(async () => {
  await cleanup();
});

/** The exact client-side error of a rejected sign-up (what F10b maps to the invite-only copy). */
function expectRejected(res: Awaited<ReturnType<typeof signUpWith>>): void {
  expect(res.error, 'the sign-up was accepted').not.toBeNull();
  expect(res.error!.message).toBe('invite_required');
  expect(res.error!.status).toBe(403);
  expect(res.data.user).toBeNull();
}

const uses = async (id: string) => ((await truth('app_invites', id)) as { uses: number }).uses;

describe('hook · the allowlist', () => {
  it('lets an allowlisted address in without a code, whatever its case', async () => {
    const email = inviteEmail('Family');
    await allowlist(email);
    const res = await signUpWith(email.toUpperCase());
    expect(res.error).toBeNull();
    expect(res.data.user?.email).toBe(email.toLowerCase());
  });

  it('rejects an address that is not on it and sends no code', async () => {
    const email = inviteEmail('stranger');
    expectRejected(await signUpWith(email));
    expect(authUsersWith(email)).toBe(0);
  });

  it('an empty or non-string code is the same as no code', async () => {
    for (const bad of ['', '   ']) {
      const email = inviteEmail('blank');
      expectRejected(await signUpWith(email, bad));
      expect(authUsersWith(email)).toBe(0);
    }
  });
});

describe('hook · a code', () => {
  it('lets a valid code in, consumes it and records the redemption', async () => {
    const inv = await makeInvite(null);
    const email = inviteEmail('guest');
    const res = await signUpWith(email, inv.code);
    expect(res.error).toBeNull();
    expect(await uses(inv.id)).toBe(1);
    const { data } = await admin
      .from('app_invite_redemptions')
      .select('email, user_id')
      .eq('invite_id', inv.id);
    expect(data).toEqual([{ email, user_id: null }]);
  });

  it('normalises what was typed: case, spaces, dashes, O/0 and I/L/1', async () => {
    const inv = await makeInvite(null);
    // Force a code with look-alike characters so the mapping is exercised.
    const code = 'o1il-O1IL-oi1l-0000';
    await admin
      .from('app_invites')
      .update({ code_hash: hashInviteCode(code) })
      .eq('id', inv.id);
    const email = inviteEmail('typed');
    const res = await signUpWith(email, '  0LIL o1il  0i1L-0o00 ');
    expect(res.error).toBeNull();
    expect(await uses(inv.id)).toBe(1);
  });

  it('is consumed: a 1-use code cannot be used twice', async () => {
    const inv = await makeInvite(null);
    expect((await signUpWith(inviteEmail('first'), inv.code)).error).toBeNull();
    const second = inviteEmail('second');
    expectRejected(await signUpWith(second, inv.code));
    expect(authUsersWith(second)).toBe(0);
    expect(await uses(inv.id)).toBe(1);
  });

  it('honours max_uses above 1 (service-issued only), then rejects', async () => {
    const inv = await makeInvite(null, { max_uses: 2 });
    expect((await signUpWith(inviteEmail('a'), inv.code)).error).toBeNull();
    expect((await signUpWith(inviteEmail('b'), inv.code)).error).toBeNull();
    expectRejected(await signUpWith(inviteEmail('c'), inv.code));
    expect(await uses(inv.id)).toBe(2);
  });

  it('rejects a wrong code, and consumes nothing', async () => {
    const inv = await makeInvite(null);
    const email = inviteEmail('wrong');
    expectRejected(await signUpWith(email, 'ZZZZ-ZZZZ-ZZZZ-ZZZZ'));
    expect(authUsersWith(email)).toBe(0);
    expect(await uses(inv.id)).toBe(0);
  });

  it('rejects an expired code', async () => {
    const inv = await makeInvite(null);
    await admin
      .from('app_invites')
      .update({ expires_at: new Date(Date.now() - 60_000).toISOString() })
      .eq('id', inv.id);
    expectRejected(await signUpWith(inviteEmail('late'), inv.code));
    expect(await uses(inv.id)).toBe(0);
  });

  it('rejects a revoked code', async () => {
    const inv = await makeInvite(null);
    await admin
      .from('app_invites')
      .update({ revoked_at: new Date().toISOString() })
      .eq('id', inv.id);
    expectRejected(await signUpWith(inviteEmail('off'), inv.code));
    expect(await uses(inv.id)).toBe(0);
  });

  it('a code locked to one address works for that address (any case) and for no other', async () => {
    const locked = inviteEmail('locked');
    const inv = await makeInvite(null, { locked_email: locked });
    const other = inviteEmail('other');
    expectRejected(await signUpWith(other, inv.code));
    expect(await uses(inv.id)).toBe(0);
    expect((await signUpWith(locked.toUpperCase(), inv.code)).error).toBeNull();
    expect(await uses(inv.id)).toBe(1);
  });

  it('concurrent sign-ups on a 1-use code: exactly one gets in', async () => {
    const inv = await makeInvite(null);
    const emails = ['race1', 'race2', 'race3', 'race4'].map(inviteEmail);
    const results = await Promise.all(emails.map((e) => signUpWith(e, inv.code)));
    expect(results.filter((r) => r.error === null)).toHaveLength(1);
    for (const loser of results.filter((r) => r.error !== null)) expectRejected(loser);
    expect(await uses(inv.id)).toBe(1);
    const { count } = await admin
      .from('app_invite_redemptions')
      .select('*', { count: 'exact', head: true })
      .eq('invite_id', inv.id);
    expect(count).toBe(1);
  });
});

describe('app_invites · uses can never exceed max_uses (defence in depth)', () => {
  // The hook's row lock serialises redemptions; this CHECK is the second line: even a hook that
  // lost its `for update` (or any other writer) cannot let more people in than the invitation allows.
  it('the schema rejects uses > max_uses, even for the table owner', async () => {
    const inv = await makeInvite(null);
    expect(() =>
      sql(`update public.app_invites set uses = max_uses + 1 where id = '${inv.id}'`),
    ).toThrow(/app_invites_uses_within_max/);
    expect(sql(`select uses from public.app_invites where id = '${inv.id}'`)).toEqual(['0']);
  });
});

describe('hook · what it gates', () => {
  it('also gates e-mail OTP and admin invitations (every path that creates a user via GoTrue)', async () => {
    const otp = inviteEmail('otp');
    const res = await anon().auth.signInWithOtp({ email: otp });
    expect(res.error?.message).toBe('invite_required');
    expect(authUsersWith(otp)).toBe(0);
    const invited = inviteEmail('adm-invite');
    const inv = await admin.auth.admin.inviteUserByEmail(invited);
    expect(inv.error?.message).toBe('invite_required');
    expect(authUsersWith(invited)).toBe(0);
  });

  it('does NOT gate service-role admin createUser (observed; test fixtures and the owner rely on it)', async () => {
    const email = inviteEmail('admin-made');
    const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
    expect(error).toBeNull();
    expect(authUsersWith(email)).toBe(1);
    await admin.auth.admin.deleteUser(data.user!.id);
  });

  it('the hook is wired to supabase_auth_admin only', () => {
    const rows =
      sql(`select r.rolname || '=' || has_function_privilege(r.oid, p.oid, 'execute')::text
                        from pg_proc p, pg_roles r
                       where p.oid = 'public.hook_before_user_created(jsonb)'::regprocedure
                         and r.rolname in ('supabase_auth_admin', 'anon', 'authenticated', 'service_role')
                       order by 1`);
    expect(rows).toEqual([
      'anon=false',
      'authenticated=false',
      'service_role=false',
      'supabase_auth_admin=true',
    ]);
    expect(
      sql(`select count(*) from information_schema.routine_privileges
            where routine_schema = 'public' and routine_name = 'hook_before_user_created'
              and grantee = 'PUBLIC'`),
    ).toEqual(['0']);
  });
});
