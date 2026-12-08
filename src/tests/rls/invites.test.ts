// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  admin,
  allowed,
  anon,
  cast,
  createActor,
  denied,
  hashInviteCode,
  makeInvite,
  newInviteCode,
  noRows,
  sql,
  truth,
  uuid,
  type Actor,
} from './fixtures';

/**
 * F10a (spec F10 §4.1, §6; ADR 0032): `app_invites` is own-row only; the
 * creator may change just `revoked_at` (null -> now) and `label`; the quota
 * trigger caps live invitations (default 5, `invite_quotas` overrides); the
 * four owner tables are closed to every Data API role.
 */
let A: Actor, B: Actor;
let done: () => Promise<void>;
const anonDb = anon();

beforeAll(async () => {
  const c = await cast();
  ({ A, B } = c);
  done = c.cleanup;
  // A creates many rows below to test the guard; the quota has its own describe with fresh actors.
  allowed(await admin.from('invite_quotas').insert({ user_id: A.id, quota: 1000 }));
});
afterAll(async () => {
  await done();
});

const row = (who: Actor, over: Record<string, unknown> = {}) => ({
  id: uuid(),
  code_hash: hashInviteCode(newInviteCode()),
  created_by: who.id,
  ...over,
});

describe('app_invites · own rows', () => {
  it('a member creates, reads and lists their own invitation', async () => {
    const r = row(A, { label: 'Mamá' });
    allowed(await A.db.from('app_invites').insert(r));
    const got = await A.db.from('app_invites').select('id, label, uses').eq('id', r.id);
    expect(got.data).toEqual([{ id: r.id, label: 'Mamá', uses: 0 }]);
  });

  it('nobody else sees it: another member, anon', async () => {
    const r = row(A);
    allowed(await A.db.from('app_invites').insert(r));
    expect((await B.db.from('app_invites').select('id').eq('id', r.id)).data).toEqual([]);
    expect((await anonDb.from('app_invites').select('id').eq('id', r.id)).data ?? []).toEqual([]);
  });

  it('cannot create one in someone else’s name, or as an owner invitation', async () => {
    denied(await A.db.from('app_invites').insert(row(B)), '42501');
    denied(await A.db.from('app_invites').insert(row(A, { created_by: null })), '42501');
  });

  it('insert is pinned: uses = 0, not revoked, one use, at most 30 days', async () => {
    denied(await A.db.from('app_invites').insert(row(A, { uses: 1 })), '42501');
    denied(
      await A.db.from('app_invites').insert(row(A, { revoked_at: new Date().toISOString() })),
      '42501',
    );
    denied(await A.db.from('app_invites').insert(row(A, { max_uses: 5 })), '42501');
    denied(
      await A.db
        .from('app_invites')
        .insert(row(A, { expires_at: new Date(Date.now() + 31 * 86_400_000).toISOString() })),
      '42501',
    );
    allowed(
      await A.db
        .from('app_invites')
        .insert(row(A, { expires_at: new Date(Date.now() + 29 * 86_400_000).toISOString() })),
    );
  });

  it('the schema rejects an over-long label and a non-lowercase locked address', async () => {
    denied(await A.db.from('app_invites').insert(row(A, { label: 'x'.repeat(61) })), '23514');
    denied(
      await A.db.from('app_invites').insert(row(A, { locked_email: 'Mixed@Case.test' })),
      '23514',
    );
  });

  it('a code hash is unique', async () => {
    const r = row(A);
    allowed(await A.db.from('app_invites').insert(r));
    denied(await B.db.from('app_invites').insert(row(B, { code_hash: r.code_hash })), '23505');
  });

  it('anon can neither read nor write', async () => {
    denied(await anonDb.from('app_invites').insert(row(A)));
    denied(await anonDb.from('app_invites').select('id'));
  });

  it('nobody deletes through the Data API', async () => {
    const r = row(A);
    allowed(await A.db.from('app_invites').insert(r));
    denied(await A.db.from('app_invites').delete().eq('id', r.id), '42501');
    expect(await truth('app_invites', r.id)).not.toBeNull();
  });
});

describe('app_invites · guard_app_invites', () => {
  const mine = async (over: Record<string, unknown> = {}) => {
    const r = row(A, over);
    allowed(await A.db.from('app_invites').insert(r));
    return r.id;
  };
  const update = (who: Actor, id: string, patch: Record<string, unknown>) =>
    who.db.from('app_invites').update(patch).eq('id', id).select('id');

  it('the creator can turn it off (revoked_at null -> now) and relabel it', async () => {
    const id = await mine();
    allowed(await update(A, id, { label: 'Tía' }));
    expect(((await truth('app_invites', id)) as { label: string }).label).toBe('Tía');
    allowed(await update(A, id, { revoked_at: '2001-01-01T00:00:00Z' }));
    const after = (await truth('app_invites', id)) as { revoked_at: string };
    // The server stamps the time itself: a client cannot backdate or forge it.
    expect(new Date(after.revoked_at).getFullYear()).toBeGreaterThanOrEqual(2026);
  });

  it('cannot turn it back on, or move a revocation', async () => {
    const id = await mine();
    allowed(await update(A, id, { revoked_at: new Date().toISOString() }));
    denied(await update(A, id, { revoked_at: null }), '42501');
    denied(await update(A, id, { revoked_at: new Date(0).toISOString() }), '42501');
    expect(((await truth('app_invites', id)) as { revoked_at: unknown }).revoked_at).not.toBeNull();
  });

  it.each([
    ['uses', { uses: 1 }],
    ['max_uses', { max_uses: 50 }],
    ['expires_at', { expires_at: new Date(Date.now() + 20 * 86_400_000).toISOString() }],
    ['locked_email', { locked_email: 'x@rls.test' }],
    ['code_hash', { code_hash: 'f'.repeat(64) }],
    ['created_by', { created_by: null }],
    ['id', { id: 'other' }],
    ['created_at', { created_at: '2020-01-01T00:00:00Z' }],
  ])('cannot change %s', async (_col, patch) => {
    const id = await mine();
    denied(await update(A, id, patch), '42501');
  });

  it('cannot hand it to someone else', async () => {
    const id = await mine();
    denied(await update(A, id, { created_by: B.id }));
    noRows(await update(B, id, { label: 'mine now' }));
  });

  it('a stranger and anon update nothing', async () => {
    const id = await mine();
    noRows(await update(B, id, { revoked_at: new Date().toISOString() }));
    expect(((await truth('app_invites', id)) as { revoked_at: unknown }).revoked_at).toBeNull();
    expect(
      (await anonDb.from('app_invites').update({ label: 'x' }).eq('id', id)).error,
    ).not.toBeNull();
  });

  it('the service role is not held to the creator rules (the owner edits expiry and uses by SQL)', async () => {
    const id = await mine();
    allowed(await admin.from('app_invites').update({ max_uses: 3 }).eq('id', id));
    expect(((await truth('app_invites', id)) as { max_uses: number }).max_uses).toBe(3);
  });
});

describe('app_invites · quota', () => {
  let Q: Actor;
  beforeAll(async () => {
    Q = await createActor('Q');
  });
  const create = (over: Record<string, unknown> = {}) =>
    Q.db.from('app_invites').insert(row(Q, over)).select('id');

  it('the 6th live invitation is rejected with invite_quota_exceeded; revoking one frees a slot', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const res = await create();
      allowed(res);
      ids.push((res.data as { id: string }[])[0]!.id);
    }
    const sixth = await create();
    denied(sixth);
    expect(sixth.error!.message).toContain('invite_quota_exceeded');

    allowed(
      await Q.db
        .from('app_invites')
        .update({ revoked_at: new Date().toISOString() })
        .eq('id', ids[0]!),
    );
    allowed(await create());
    denied(await create());
  });

  it('a used invitation keeps counting after it is revoked or expires; an expired unused one does not', async () => {
    const W = await createActor('W');
    const mk = (over: Record<string, unknown>) => admin.from('app_invites').insert(row(W, over));
    allowed(await mk({ uses: 1, revoked_at: new Date().toISOString() })); // used, then turned off: counts
    allowed(await mk({ expires_at: new Date(Date.now() - 1000).toISOString() })); // expired unused: free
    allowed(await mk({ revoked_at: new Date().toISOString() })); // revoked unused: free
    for (let i = 0; i < 4; i += 1) allowed(await W.db.from('app_invites').insert(row(W)));
    denied(await W.db.from('app_invites').insert(row(W)));
    expect((await W.db.from('app_invites').select('id')).data).toHaveLength(7);
  });

  it('invite_quotas overrides the default, up and down', async () => {
    const R = await createActor('R');
    allowed(await admin.from('invite_quotas').insert({ user_id: R.id, quota: 7 }));
    for (let i = 0; i < 7; i += 1) allowed(await R.db.from('app_invites').insert(row(R)));
    denied(await R.db.from('app_invites').insert(row(R)));

    const S = await createActor('S');
    allowed(await admin.from('invite_quotas').insert({ user_id: S.id, quota: 0 }));
    denied(await S.db.from('app_invites').insert(row(S)));
    allowed(await admin.from('invite_quotas').update({ quota: 1 }).eq('user_id', S.id));
    allowed(await S.db.from('app_invites').insert(row(S)));
    denied(await S.db.from('app_invites').insert(row(S)));
  });

  it('owner invitations (created_by null) are outside every quota', async () => {
    for (let i = 0; i < 7; i += 1) await makeInvite(null);
  });

  it('quota rows are bounded 0..1000', async () => {
    denied(await admin.from('invite_quotas').insert({ user_id: Q.id, quota: -1 }), '23514');
    denied(await admin.from('invite_quotas').insert({ user_id: Q.id, quota: 1001 }), '23514');
  });
});

describe('the owner tables are closed to every Data API role', () => {
  const TABLES = [
    'app_invite_redemptions',
    'signup_allowlist',
    'invite_quotas',
    'invite_preview_attempts',
  ];

  it.each(TABLES)('%s: authenticated and anon can neither read nor write', async (table) => {
    for (const db of [A.db, anonDb]) {
      denied(await db.from(table).select('*'));
      denied(await db.from(table).insert({}));
    }
  });

  it.each([...TABLES, 'app_invites'])('%s: RLS on; no grant to anon', (table) => {
    expect(
      sql(`select relrowsecurity::text from pg_class where oid = 'public.${table}'::regclass`),
    ).toEqual(['true']);
    expect(
      sql(`select count(*) from information_schema.role_table_grants
            where table_schema = 'public' and table_name = '${table}' and grantee = 'anon'`),
    ).toEqual(['0']);
  });

  it.each(TABLES)('%s: no policy and no grant to authenticated', (table) => {
    expect(sql(`select count(*) from pg_policies where tablename = '${table}'`)).toEqual(['0']);
    expect(
      sql(`select count(*) from information_schema.role_table_grants
            where table_schema = 'public' and table_name = '${table}' and grantee = 'authenticated'`),
    ).toEqual(['0']);
  });

  it('app_invites grants authenticated only select, insert, update', () => {
    expect(
      sql(`select privilege_type from information_schema.role_table_grants
            where table_schema = 'public' and table_name = 'app_invites' and grantee = 'authenticated'
            order by 1`),
    ).toEqual(['INSERT', 'SELECT', 'UPDATE']);
  });

  it('app_invites keeps its three own-row policies, all to authenticated', () => {
    expect(
      sql(`select cmd || '|' || array_to_string(roles, ',') from pg_policies
            where schemaname = 'public' and tablename = 'app_invites' order by 1`),
    ).toEqual(['INSERT|authenticated', 'SELECT|authenticated', 'UPDATE|authenticated']);
  });

  it('the guard and the quota are real triggers', () => {
    expect(
      sql(`select t.tgname from pg_trigger t
            where t.tgrelid = 'public.app_invites'::regclass and not t.tgisinternal and t.tgenabled <> 'D'
            order by 1`),
    ).toEqual(['app_invites_quota', 'guard_app_invites']);
  });
});
