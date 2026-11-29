// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  admin,
  allowed,
  cast,
  denied,
  expenseRow,
  groupRow,
  LOCAL,
  seed,
  settlementRow,
  sql,
  truth,
  uuid,
  createActor,
  type Actor,
} from './fixtures';

/**
 * B21a (risk:high) / migration 018: database integrity.
 *
 * Behaviour contracts:
 *  1. A non-admin member cannot change a group's name, description, type, currency, settings,
 *     total_expenses, extra or members[] (the guard, 42501); an admin still can, except the
 *     currency once the group has rows (23514): a flip would reinterpret every amount.
 *  2. members[] always names exactly the people in member_ids (23514, every writer).
 *  3. expenses/settlements: amount > 0, splits sum to the amount (0.01 tolerance) with no negative
 *     share, and bounded text/array sizes (23514).
 *  4. profiles: the client cannot self-assert isAdmin/permissions (forced to the defaults) and
 *     name/email/avatarUrl are length-bounded.
 *  5. receipts bucket: raster images only (no SVG), a per-expense object cap, and avatars are
 *     readable only by people the reader already shares context with.
 */
const MIGRATION = resolve(__dirname, '../../../db/migrations/20260928000018_db_integrity.sql');
const CHECK_VIOLATION = '23514';
const GUARD = '42501';

let A: Actor, B: Actor, C: Actor;
let done: () => Promise<void>;

beforeAll(async () => {
  const c = await cast();
  ({ A, B, C } = c);
  done = c.cleanup;
});
afterAll(() => done());

const entry = (a: Actor, role = 'member') => ({
  userId: a.id,
  displayName: a.name,
  role,
  joinedAt: new Date().toISOString(),
});
const groupWithC = () => seed('expense_groups', groupRow(A, [C]));

describe('group settings are admin-only (guard_expense_groups)', () => {
  it.each([
    ['name', { name: 'Pwned' }],
    ['description', { description: 'Pwned' }],
    ['type', { type: 'other' }],
    ['currency', { currency: 'JPY' }],
    ['settings', { settings: { x: 1 } }],
    ['total_expenses', { total_expenses: 999999 }],
    ['extra', { extra: { kind: 'x' } }],
    [
      'members',
      () => ({
        members: [{ userId: A.id, displayName: 'Hacked', role: 'admin', joinedAt: 'x' }, entry(C)],
      }),
    ],
  ] as [string, Record<string, unknown> | (() => Record<string, unknown>)][])(
    'a plain member cannot change %s (42501) and the row keeps its value',
    async (_label, make) => {
      const patch = typeof make === 'function' ? make() : make;
      const g = await groupWithC();
      denied(await C.db.from('expense_groups').update(patch).eq('id', g.id), GUARD);
      const after = (await truth('expense_groups', g.id as string))!;
      for (const key of Object.keys(patch)) expect(after[key]).toEqual(g[key]);
    },
  );

  it('an admin may rename the group and change its description, type and settings', async () => {
    const g = await groupWithC();
    allowed(
      await A.db
        .from('expense_groups')
        .update({ name: 'Renamed', description: 'd', type: 'family', settings: { k: 1 } })
        .eq('id', g.id),
    );
    expect((await truth('expense_groups', g.id as string))!.name).toBe('Renamed');
  });

  it('an admin may change the currency while the group has no expense or settlement', async () => {
    const g = await groupWithC();
    allowed(await A.db.from('expense_groups').update({ currency: 'USD' }).eq('id', g.id));
    expect((await truth('expense_groups', g.id as string))!.currency).toBe('USD');
  });

  it('the currency is frozen once the group has an expense (23514), even for an admin', async () => {
    const g = await groupWithC();
    await seed('expenses', expenseRow(A, [C], { group_id: g.id }));
    denied(
      await A.db.from('expense_groups').update({ currency: 'JPY' }).eq('id', g.id),
      CHECK_VIOLATION,
    );
    expect((await truth('expense_groups', g.id as string))!.currency).toBe('MXN');
  });

  it('the currency is frozen once the group has a settlement, also for an expense the admin cannot see', async () => {
    const g = await groupWithC();
    await seed('settlements', settlementRow(C, C, A, { group_id: g.id }));
    denied(
      await A.db.from('expense_groups').update({ currency: 'JPY' }).eq('id', g.id),
      CHECK_VIOLATION,
    );
    const g2 = await groupWithC();
    // The expense names only C, so A reads it through the group today; the freeze must not depend on that.
    await seed('expenses', expenseRow(C, [], { group_id: g2.id, member_ids: [C.id] }));
    denied(
      await A.db.from('expense_groups').update({ currency: 'JPY' }).eq('id', g2.id),
      CHECK_VIOLATION,
    );
  });

  it('re-sending the same currency is not a change', async () => {
    const g = await groupWithC();
    await seed('expenses', expenseRow(A, [C], { group_id: g.id }));
    allowed(
      await A.db
        .from('expense_groups')
        .update({ currency: 'MXN', name: 'Same currency' })
        .eq('id', g.id),
    );
  });
});

describe('members[] agrees with member_ids', () => {
  it('rejects an insert whose members[] names someone who is not in member_ids (23514)', async () => {
    const row = groupRow(A, [C]);
    row.members = [
      entry(A, 'admin'),
      entry(C),
      { userId: uuid(), displayName: 'Phantom', role: 'member', joinedAt: 'x' },
    ];
    denied(await A.db.from('expense_groups').insert(row), CHECK_VIOLATION);
    expect(await truth('expense_groups', row.id)).toBeNull();
  });

  it('rejects members[] that omits someone in member_ids, a duplicate entry and an empty list (23514)', async () => {
    const missing = groupRow(A, [C]);
    missing.members = [entry(A, 'admin')];
    denied(await A.db.from('expense_groups').insert(missing), CHECK_VIOLATION);
    const dup = groupRow(A, [C]);
    dup.members = [entry(A, 'admin'), entry(C), entry(C)];
    denied(await A.db.from('expense_groups').insert(dup), CHECK_VIOLATION);
    const empty = groupRow(A, [C]);
    empty.members = [];
    denied(await A.db.from('expense_groups').insert(empty), CHECK_VIOLATION);
  });

  it('applies to the service role too: it is the constraint, not RLS', async () => {
    const row = groupRow(A, [C]);
    row.members = [entry(A, 'admin')];
    denied(await admin.from('expense_groups').insert(row), CHECK_VIOLATION);
  });

  it('an admin who writes a phantom into members[] is rejected, and adding a real member in both columns is accepted', async () => {
    const g = await groupWithC();
    denied(
      await A.db
        .from('expense_groups')
        .update({ members: [entry(A, 'admin'), entry(C), entry(B)] })
        .eq('id', g.id),
      CHECK_VIOLATION,
    );
    denied(
      await A.db
        .from('expense_groups')
        .update({ member_ids: [A.id, C.id, B.id] })
        .eq('id', g.id),
      /^(23514|42501)$/,
    );
    expect((await truth('expense_groups', g.id as string))!.member_ids).toEqual([A.id, C.id]);
  });

  it('removing a member from both columns in one patch is accepted', async () => {
    const g = await groupWithC();
    allowed(
      await A.db
        .from('expense_groups')
        .update({ members: [entry(A, 'admin')], member_ids: [A.id] })
        .eq('id', g.id),
    );
  });
});

describe('text and array bounds', () => {
  it('group name (1..100) and description (<= 500)', async () => {
    denied(
      await A.db.from('expense_groups').insert(groupRow(A, [C], { name: 'x'.repeat(101) })),
      CHECK_VIOLATION,
    );
    denied(
      await A.db.from('expense_groups').insert(groupRow(A, [C], { name: '' })),
      CHECK_VIOLATION,
    );
    denied(
      await A.db.from('expense_groups').insert(groupRow(A, [C], { description: 'x'.repeat(501) })),
      CHECK_VIOLATION,
    );
    allowed(
      await A.db
        .from('expense_groups')
        .insert(groupRow(A, [C], { name: 'x'.repeat(100), description: 'x'.repeat(500) })),
    );
  });
});

describe('expense amounts and splits', () => {
  const insert = (over: Record<string, unknown>) =>
    A.db.from('expenses').insert(expenseRow(A, [C], over));

  it('accepts a normal expense, including a 0 share and a sum within 0.01 of the amount', async () => {
    allowed(await insert({}));
    allowed(
      await insert({
        amount: 100,
        splits: [
          { userId: A.id, amount: 100 },
          { userId: C.id, amount: 0 },
        ],
      }),
    );
    allowed(
      await insert({
        amount: 100,
        splits: [
          { userId: A.id, amount: 33.33 },
          { userId: C.id, amount: 66.67 },
        ],
      }),
    );
    allowed(
      await insert({
        amount: 10,
        splits: [
          { userId: A.id, amount: 5.005 },
          { userId: C.id, amount: 5 },
        ],
      }),
    );
  });

  it.each([0, -100])('rejects amount %s (23514)', async (amount) => {
    denied(
      await insert({
        amount,
        splits: [
          { userId: A.id, amount: 0 },
          { userId: C.id, amount: 0 },
        ],
      }),
      CHECK_VIOLATION,
    );
  });

  it('rejects splits that do not sum to the amount (23514): the forged balance', async () => {
    denied(
      await insert({ amount: 100, splits: [{ userId: A.id, amount: 5000 }] }),
      CHECK_VIOLATION,
    );
    denied(
      await insert({
        amount: 100,
        splits: [
          { userId: A.id, amount: 50 },
          { userId: C.id, amount: 49.9 },
        ],
      }),
      CHECK_VIOLATION,
    );
    denied(await insert({ amount: 100, splits: [] }), CHECK_VIOLATION);
  });

  it('rejects a negative share even when the sum matches, and a share that is not a number (23514)', async () => {
    denied(
      await insert({
        amount: 100,
        splits: [
          { userId: A.id, amount: 150 },
          { userId: C.id, amount: -50 },
        ],
      }),
      CHECK_VIOLATION,
    );
    denied(
      await insert({ amount: 100, splits: [{ userId: A.id, amount: '100' }] }),
      CHECK_VIOLATION,
    );
    denied(await insert({ amount: 100, splits: [{ userId: A.id }] }), /^(23514|42501)$/); // the policy may answer first
    denied(await insert({ amount: 100, splits: [7] }), /^(23514|42501)$/);
  });

  it('applies on update and to the service role', async () => {
    const e = await seed('expenses', expenseRow(A, [C]));
    denied(await A.db.from('expenses').update({ amount: 999 }).eq('id', e.id), CHECK_VIOLATION);
    denied(await A.db.from('expenses').update({ amount: -1 }).eq('id', e.id), CHECK_VIOLATION);
    allowed(
      await A.db
        .from('expenses')
        .update({
          amount: 200,
          splits: [
            { userId: A.id, amount: 100 },
            { userId: C.id, amount: 100 },
          ],
        })
        .eq('id', e.id),
    );
    denied(
      await admin.from('expenses').insert(expenseRow(A, [C], { amount: -5 })),
      CHECK_VIOLATION,
    );
  });

  it('bounds description (1..200), notes (<= 2000) and the tags/images/splits arrays', async () => {
    denied(await insert({ description: 'x'.repeat(201) }), CHECK_VIOLATION);
    denied(await insert({ description: '' }), CHECK_VIOLATION);
    denied(await insert({ notes: 'x'.repeat(2001) }), CHECK_VIOLATION);
    denied(await insert({ tags: Array.from({ length: 51 }, (_, i) => `t${i}`) }), CHECK_VIOLATION);
    denied(
      await insert({ images: Array.from({ length: 11 }, (_, i) => `expenses/x/${i}.jpg`) }),
      CHECK_VIOLATION,
    );
    allowed(await insert({ description: 'x'.repeat(200), notes: 'x'.repeat(2000) }));
  });
});

describe('settlement amounts', () => {
  const insert = (over: Record<string, unknown>) =>
    A.db.from('settlements').insert(settlementRow(A, A, C, over));

  it('accepts a positive amount', async () => {
    allowed(await insert({}));
  });

  it.each([0, -50])('rejects amount %s (23514)', async (amount) => {
    denied(await insert({ amount }), CHECK_VIOLATION);
  });

  it('bounds the notes (<= 2000)', async () => {
    denied(await insert({ notes: 'x'.repeat(2001) }), CHECK_VIOLATION);
  });
});

describe('profiles', () => {
  it('forces isAdmin=false and permissions=[] on a client insert, and keeps them on a client update', async () => {
    const U = await createActor('P');
    await admin.from('profiles').delete().eq('id', U.id);
    allowed(
      await U.db
        .from('profiles')
        .insert({ id: U.id, name: 'P', isAdmin: true, permissions: ['everything'] }),
    );
    const row = (await truth('profiles', U.id))!;
    expect(row.isAdmin).toBe(false);
    expect(row.permissions).toEqual([]);

    allowed(
      await U.db
        .from('profiles')
        .update({ isAdmin: true, permissions: ['x'], name: 'Renamed' })
        .eq('id', U.id),
    );
    const after = (await truth('profiles', U.id))!;
    expect(after.isAdmin).toBe(false);
    expect(after.permissions).toEqual([]);
    expect(after.name).toBe('Renamed');
  });

  it('the service role (no JWT) may still set them', async () => {
    const U = await createActor('Q');
    allowed(
      await admin
        .from('profiles')
        .update({ isAdmin: true, permissions: ['x'] })
        .eq('id', U.id),
    );
    const row = (await truth('profiles', U.id))!;
    expect(row.isAdmin).toBe(true);
    expect(row.permissions).toEqual(['x']);
  });

  it('bounds name (<= 200), email (<= 320) and avatarUrl (<= 2048)', async () => {
    denied(
      await A.db
        .from('profiles')
        .update({ name: 'x'.repeat(201) })
        .eq('id', A.id),
      CHECK_VIOLATION,
    );
    denied(
      await A.db
        .from('profiles')
        .update({ email: 'x'.repeat(321) })
        .eq('id', A.id),
      CHECK_VIOLATION,
    );
    denied(
      await A.db
        .from('profiles')
        .update({ avatarUrl: 'x'.repeat(2049) })
        .eq('id', A.id),
      CHECK_VIOLATION,
    );
    allowed(
      await A.db
        .from('profiles')
        .update({ name: 'x'.repeat(200) })
        .eq('id', A.id),
    );
  });
});

describe('receipts bucket', () => {
  const blob = (
    type: string,
    body = '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>',
  ) => new Blob([body], { type });
  const up = (who: Actor, path: string, type: string) =>
    who.db.storage.from('receipts').upload(path, blob(type), { contentType: type });

  it('is private, 5 MiB, and allows jpeg, png, webp and avif only', async () => {
    const { data } = await admin.storage.getBucket('receipts');
    expect(data).toMatchObject({ public: false, file_size_limit: 5242880 });
    expect([...(data!.allowed_mime_types ?? [])].sort()).toEqual([
      'image/avif',
      'image/jpeg',
      'image/png',
      'image/webp',
    ]);
  });

  it('refuses an SVG upload (script on the storage origin) and accepts a jpeg', async () => {
    const e = await seed('expenses', expenseRow(A, [C]));
    expect((await up(A, `expenses/${e.id}/${uuid()}.svg`, 'image/svg+xml')).error).not.toBeNull();
    expect((await up(A, `expenses/${e.id}/${uuid()}.jpg`, 'image/jpeg')).error).toBeNull();
  });

  it('caps the objects per expense at 10: the 11th insert is refused, a replacement of an existing one is not', async () => {
    const e = await seed('expenses', expenseRow(A, [C]));
    const first = `expenses/${e.id}/${uuid()}.jpg`;
    expect((await up(A, first, 'image/jpeg')).error).toBeNull();
    for (let i = 1; i < 10; i++)
      expect((await up(A, `expenses/${e.id}/${uuid()}.jpg`, 'image/jpeg')).error).toBeNull();
    expect((await up(A, `expenses/${e.id}/${uuid()}.jpg`, 'image/jpeg')).error).not.toBeNull();
    const again = await A.db.storage
      .from('receipts')
      .upload(first, blob('image/jpeg', 'x'), { contentType: 'image/jpeg', upsert: true });
    expect(again.error).toBeNull();
    await admin.storage
      .from('receipts')
      .remove(
        ((await admin.storage.from('receipts').list(`expenses/${e.id}`)).data ?? []).map(
          (o) => `expenses/${e.id}/${o.name}`,
        ),
      );
  });

  it('avatars: the owner, a friend and a group-mate read them; a stranger can neither list nor download them', async () => {
    const path = `avatars/${A.id}/${uuid()}.jpg`;
    const put = await admin.storage
      .from('receipts')
      .upload(path, blob('image/jpeg', 'x'), { contentType: 'image/jpeg' });
    expect(put.error).toBeNull();
    try {
      expect((await A.db.storage.from('receipts').download(path)).error).toBeNull();
      expect((await C.db.storage.from('receipts').download(path)).error).toBeNull(); // accepted friend
      expect((await B.db.storage.from('receipts').download(path)).error).not.toBeNull();
      expect((await B.db.storage.from('receipts').list('avatars')).data ?? []).toEqual([]);
      expect(
        ((await C.db.storage.from('receipts').list('avatars')).data ?? []).map((o) => o.name),
      ).toContain(A.id);

      await seed('expense_groups', groupRow(A, [C]));
      const stranger = await createActor('Stranger');
      expect((await stranger.db.storage.from('receipts').download(path)).error).not.toBeNull();
      const g = await seed('expense_groups', groupRow(A, [C]));
      await admin
        .from('expense_groups')
        .update({
          member_ids: [A.id, C.id, stranger.id],
          members: [entry(A, 'admin'), entry(C), entry(stranger)],
        })
        .eq('id', g.id);
      expect((await stranger.db.storage.from('receipts').download(path)).error).toBeNull(); // shares a group now
    } finally {
      await admin.storage.from('receipts').remove([path]);
    }
  });
});

describe('migration 018 down path', () => {
  const sections = () => {
    const [head, tail] = readFileSync(MIGRATION, 'utf8').split(/^-- migrate:down\s*$/m);
    return { up: head!.replace(/^-- migrate:up\s*$/m, ''), down: tail ?? '' };
  };
  const psql = (script: string) =>
    execFileSync('psql', [LOCAL.dbUrl, '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
      encoding: 'utf8',
      input: script,
    });
  const state = `select 'constraints=' || count(*)::text from pg_constraint where conname in
      ('expense_groups_members_match_ids','expense_groups_text_bounds','expenses_amount_splits_valid','expenses_text_bounds',
       'settlements_amount_positive','settlements_text_bounds','profiles_text_bounds')`;

  it('down removes every constraint of the migration; up restores them (rolled-back transaction)', () => {
    const { up, down } = sections();
    const out = psql(`begin;\n${down}\n${state};\n${up}\n${state};\nrollback;\n${state};\n`)
      .split('\n')
      .filter((l) => l.startsWith('constraints='));
    expect(out).toEqual(['constraints=0', 'constraints=7', 'constraints=7']);
  });

  it('every constraint it adds is validated and its helper functions are never executable by anon', () => {
    const rows = sql(
      `select count(*)::text from pg_constraint where convalidated = false and connamespace = 'public'::regnamespace`,
    );
    expect(rows).toEqual(['0']);
    const leak = sql(`select proname from pg_proc where pronamespace = 'public'::regnamespace
                        and proname in ('group_members_match_ids','expense_splits_valid','group_has_rows')
                        and has_function_privilege('anon', oid, 'execute')`);
    expect(leak).toEqual([]);
  });
});
