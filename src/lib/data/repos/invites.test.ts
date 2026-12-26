// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { OfflineWriteError } from '@/lib/offline-write';
import { $user } from '@/stores/session';
import type { AuthUser } from '@cyber-eco/types';

/**
 * F10b (spec F10 §3.3, §4.1, §5; CLAUDE.md rules 7 and 11): `repos/invites.ts` is the only door to
 * `app_invites` and the two invitation functions. Behavior contracts:
 *  - `create` generates the code on the device, stores ONLY its hash, and returns the link once;
 *  - the insert carries what the RLS policy expects (own uid, lower-case locked e-mail, no uses);
 *  - `revoke` changes only `revoked_at`;
 *  - the server's `invite_quota_exceeded` becomes a typed error;
 *  - every writer refuses offline before any request starts;
 *  - `preview` / `claim` parse what the SQL functions return, whatever else they send.
 */
const { client, calls } = vi.hoisted(() => {
  const calls: { table: string; op: string; payload?: unknown; filters: unknown[][] }[] = [];
  const state: {
    insertResult: { data: unknown; error: unknown };
    updateResult: { error: unknown };
    selectResult: { data: unknown; error: unknown };
    rpcResult: { data: unknown; error: unknown };
    rpcCalls: { name: string; args: unknown }[];
  } = {
    insertResult: { data: null, error: null },
    updateResult: { error: null },
    selectResult: { data: [], error: null },
    rpcResult: { data: null, error: null },
    rpcCalls: [],
  };
  const builder = (table: string) => {
    const call = { table, op: 'select', filters: [] as unknown[][], payload: undefined as unknown };
    calls.push(call);
    const chain: Record<string, unknown> = {
      insert: (payload: unknown) => {
        call.op = 'insert';
        call.payload = payload;
        return chain;
      },
      update: (payload: unknown) => {
        call.op = 'update';
        call.payload = payload;
        return chain;
      },
      select: () => chain,
      eq: (...args: unknown[]) => {
        call.filters.push(['eq', ...args]);
        return chain;
      },
      order: () => chain,
      single: () => Promise.resolve(state.insertResult),
      then: (resolve: (v: unknown) => unknown) =>
        resolve(call.op === 'update' ? state.updateResult : state.selectResult),
    };
    return chain;
  };
  const client = {
    state,
    from: builder,
    rpc: (name: string, args: unknown) => {
      state.rpcCalls.push({ name, args });
      return Promise.resolve(state.rpcResult);
    },
  };
  return { client, calls };
});
vi.mock('../client', () => ({
  requireSupabase: () => client,
  SupabaseDisabledError: class SupabaseDisabledError extends Error {},
}));

// `require-adapter` (assertOnline, requireUid) imports the adapter module; on the default backend this repo never uses it.
vi.mock('@/lib/data/adapter', () => ({ storageAdapter: null, dataBackend: 'supabase' }));

import {
  InviteQuotaError,
  claim,
  create,
  createGroupLink,
  joinGroup,
  joinLink,
  list,
  listGroupLinks,
  preview,
  quota,
  revoke,
} from './invites';

const USER = { uid: 'u-ana', email: 'ana@example.com', displayName: 'Ana' } as unknown as AuthUser;

const dbRow = (over: Record<string, unknown> = {}) => ({
  id: 'inv-1',
  created_by: 'u-ana',
  label: 'Mamá',
  locked_email: null,
  expires_at: '2026-12-22T12:00:00+00:00',
  max_uses: 1,
  uses: 0,
  revoked_at: null,
  created_at: '2026-12-08T12:00:00+00:00',
  ...over,
});

beforeEach(() => {
  calls.length = 0;
  client.state.rpcCalls.length = 0;
  client.state.insertResult = { data: dbRow(), error: null };
  client.state.updateResult = { error: null };
  client.state.selectResult = { data: [], error: null };
  client.state.rpcResult = { data: null, error: null };
  $user.set(USER);
});
afterEach(() => {
  $user.set(null);
  Reflect.deleteProperty(navigator, 'onLine');
});

describe('create', () => {
  it('stores only the hash of a freshly generated code and returns code, link and row once', async () => {
    const result = await create({ label: '  Mamá ', lockedEmail: undefined });
    const insert = calls.find((c) => c.op === 'insert');
    expect(insert?.table).toBe('app_invites');
    const row = insert?.payload as Record<string, unknown>;

    expect(result.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
    const expectedHash = createHash('sha256').update(result.code.replaceAll('-', '')).digest('hex');
    expect(row.code_hash).toBe(expectedHash);
    // The code itself, in any form, is never sent to the database.
    expect(JSON.stringify(row)).not.toContain(result.code);
    expect(JSON.stringify(row)).not.toContain(result.code.replaceAll('-', ''));

    expect(row).toMatchObject({ created_by: 'u-ana', label: 'Mamá' });
    expect(typeof row.id).toBe('string');
    // The server owns uses / max_uses / revoked_at / expires_at (RLS insert check).
    for (const key of ['uses', 'max_uses', 'revoked_at', 'expires_at']) {
      expect(row).not.toHaveProperty(key);
    }

    expect(result.link).toBe(`${window.location.origin}/auth/signup/#invite=${result.code}`);
    expect(result.invite).toMatchObject({ id: 'inv-1', label: 'Mamá', uses: 0, revokedAt: null });
  });

  it('lower-cases the locked e-mail and drops an empty label', async () => {
    await create({ label: '   ', lockedEmail: ' Rosa@Gmail.COM ' });
    const row = calls.find((c) => c.op === 'insert')?.payload as Record<string, unknown>;
    expect(row.locked_email).toBe('rosa@gmail.com');
    expect(row).not.toHaveProperty('label');
  });

  it('every call makes a different code', async () => {
    const a = await create({});
    const b = await create({});
    expect(a.code).not.toBe(b.code);
  });

  it('maps the quota trigger error to InviteQuotaError', async () => {
    client.state.insertResult = {
      data: null,
      error: { message: 'invite_quota_exceeded', code: 'P0403' },
    };
    await expect(create({})).rejects.toBeInstanceOf(InviteQuotaError);
  });

  it('passes any other error through (never rewritten as a quota problem)', async () => {
    client.state.insertResult = { data: null, error: { message: 'boom', code: '500' } };
    await expect(create({})).rejects.not.toBeInstanceOf(InviteQuotaError);
  });

  it('refuses offline before any request starts (ADR 0015)', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    await expect(create({})).rejects.toBeInstanceOf(OfflineWriteError);
    expect(calls).toHaveLength(0);
  });
});

describe('revoke', () => {
  it('updates revoked_at of that one row and nothing else', async () => {
    await revoke('inv-1');
    const update = calls.find((c) => c.op === 'update');
    expect(update?.table).toBe('app_invites');
    expect(Object.keys(update?.payload as object)).toEqual(['revoked_at']);
    expect(update?.filters).toContainEqual(['eq', 'id', 'inv-1']);
  });

  it('refuses offline before any request starts', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    await expect(revoke('inv-1')).rejects.toBeInstanceOf(OfflineWriteError);
    expect(calls).toHaveLength(0);
  });

  it('throws the database error', async () => {
    client.state.updateResult = { error: { message: 'nope' } };
    await expect(revoke('inv-1')).rejects.toMatchObject({ message: 'nope' });
  });
});

describe('list (my_invites)', () => {
  it('reads the caller own invitations through the definer function, as camelCase with who joined', async () => {
    client.state.rpcResult = {
      data: [
        { ...dbRow(), joined: [] },
        { ...dbRow({ id: 'inv-2', uses: 1 }), joined: [{ user_id: 'u-rosa', name: 'Rosa' }] },
      ],
      error: null,
    };
    const rows = await list();
    expect(client.state.rpcCalls).toEqual([{ name: 'my_invites', args: undefined }]);
    expect(rows.map((r) => r.id)).toEqual(['inv-1', 'inv-2']);
    expect(rows[1]).toMatchObject({
      uses: 1,
      maxUses: 1,
      expiresAt: '2026-12-22T12:00:00+00:00',
      joined: [{ userId: 'u-rosa', name: 'Rosa' }],
    });
    expect(rows[0]?.joined).toEqual([]);
    expect(rows[0]).not.toHaveProperty('code_hash');
    // No table read: the redemption e-mail and the hash never come back through this path.
    expect(calls).toHaveLength(0);
  });

  it('works offline (a read)', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    client.state.rpcResult = { data: [], error: null };
    await expect(list()).resolves.toEqual([]);
  });

  it('throws the database error', async () => {
    client.state.rpcResult = { data: null, error: { message: 'nope' } };
    await expect(list()).rejects.toMatchObject({ message: 'nope' });
  });
});

describe('quota (my_invite_quota)', () => {
  it('returns the server figures', async () => {
    client.state.rpcResult = { data: { quota: 8, live: 3, left: 5 }, error: null };
    expect(await quota()).toEqual({ quota: 8, live: 3, left: 5 });
    expect(client.state.rpcCalls).toEqual([{ name: 'my_invite_quota', args: undefined }]);
  });
});

describe('preview', () => {
  it('sends the code as typed (the function normalises it) and parses a real code', async () => {
    client.state.rpcResult = {
      data: {
        status: 'ok',
        inviter_name: 'Ana',
        locked: true,
        masked_email: 'r***@gmail.com',
        expires_at: '2026-12-22T12:00:00+00:00',
        something_new: 1,
      },
      error: null,
    };
    const result = await preview('k7qm 2xra');
    expect(client.state.rpcCalls).toEqual([
      { name: 'preview_app_invite', args: { p_code: 'k7qm 2xra' } },
    ]);
    expect(result).toEqual({
      status: 'ok',
      inviterName: 'Ana',
      locked: true,
      maskedEmail: 'r***@gmail.com',
      expiresAt: '2026-12-22T12:00:00+00:00',
      kind: 'app',
      groupName: null,
      memberCount: null,
    });
  });

  it('a bare invalid stays bare', async () => {
    client.state.rpcResult = { data: { status: 'invalid' }, error: null };
    expect(await preview('nope')).toEqual({ status: 'invalid' });
  });

  it.each(['expired', 'used_up', 'revoked'] as const)('passes the %s status through', async (s) => {
    client.state.rpcResult = {
      data: {
        status: s,
        inviter_name: 'Ana',
        locked: false,
        masked_email: null,
        expires_at: '2026-12-22T12:00:00+00:00',
      },
      error: null,
    };
    expect((await preview('K7QM')).status).toBe(s);
  });

  it('is not a write: it works offline only as far as the network lets it (no OfflineWriteError)', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    client.state.rpcResult = { data: { status: 'invalid' }, error: null };
    await expect(preview('x')).resolves.toEqual({ status: 'invalid' });
  });

  it('throws the network or database error rather than pretending the code is invalid', async () => {
    client.state.rpcResult = { data: null, error: { message: 'Failed to fetch' } };
    await expect(preview('x')).rejects.toMatchObject({ message: 'Failed to fetch' });
  });
});

describe('claim', () => {
  it('is null when there is nothing to claim', async () => {
    expect(await claim()).toBeNull();
    expect(client.state.rpcCalls).toEqual([{ name: 'claim_app_invite', args: undefined }]);
  });

  it('returns the inviter and whether this call made the friendship', async () => {
    client.state.rpcResult = {
      data: { inviter_id: 'u-rosa', inviter_name: 'Rosa', friended: true },
      error: null,
    };
    expect(await claim()).toEqual({ inviterId: 'u-rosa', inviterName: 'Rosa', friended: true });
  });

  it('an owner invitation has no inviter', async () => {
    client.state.rpcResult = {
      data: { inviter_id: null, inviter_name: null, friended: false },
      error: null,
    };
    expect(await claim()).toEqual({ inviterId: null, inviterName: null, friended: false });
  });

  it('refuses offline before any request starts (it writes the friendship)', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    await expect(claim()).rejects.toBeInstanceOf(OfflineWriteError);
    expect(client.state.rpcCalls).toHaveLength(0);
  });
});

describe('joinLink', () => {
  it('is the /join/ page with the code in the fragment', () => {
    expect(joinLink('K7QM-2XRA-9BCD-EF12')).toBe(
      `${window.location.origin}/join/#invite=K7QM-2XRA-9BCD-EF12`,
    );
  });
});

describe('createGroupLink', () => {
  const groupRow = (over: Record<string, unknown> = {}) =>
    dbRow({ max_uses: 10, group_id: 'g1', ...over });

  it('stores only the hash, the group, the uses and an expiry, and returns code and link once', async () => {
    client.state.insertResult = { data: groupRow(), error: null };
    const before = Date.now();
    const result = await createGroupLink('g1', { expiresInDays: 7, maxUses: 10, label: ' Trip ' });
    const insert = calls.find((c) => c.op === 'insert');
    expect(insert?.table).toBe('app_invites');
    const row = insert?.payload as Record<string, unknown>;

    const expectedHash = createHash('sha256').update(result.code.replaceAll('-', '')).digest('hex');
    expect(row.code_hash).toBe(expectedHash);
    expect(JSON.stringify(row)).not.toContain(result.code);
    expect(row).toMatchObject({ created_by: 'u-ana', group_id: 'g1', max_uses: 10, label: 'Trip' });
    expect(row).not.toHaveProperty('locked_email');

    const expires = new Date(row.expires_at as string).getTime();
    expect(expires).toBeLessThanOrEqual(Date.now() + 7 * 86_400_000);
    expect(expires).toBeGreaterThan(before + 6.9 * 86_400_000);

    expect(result.link).toBe(`${window.location.origin}/join/#invite=${result.code}`);
    expect(result.invite).toMatchObject({ groupId: 'g1', maxUses: 10 });
  });

  it('never asks for more than the 30 days the server allows, whatever the clock rounding', async () => {
    client.state.insertResult = { data: groupRow(), error: null };
    await createGroupLink('g1', { expiresInDays: 30, maxUses: 50 });
    const row = calls.find((c) => c.op === 'insert')?.payload as Record<string, unknown>;
    expect(new Date(row.expires_at as string).getTime()).toBeLessThan(Date.now() + 30 * 86_400_000);
  });

  it('maps the quota trigger error to InviteQuotaError', async () => {
    client.state.insertResult = { data: null, error: { message: 'invite_quota_exceeded' } };
    await expect(createGroupLink('g1', { expiresInDays: 1, maxUses: 1 })).rejects.toBeInstanceOf(
      InviteQuotaError,
    );
  });

  it('refuses offline before any request starts', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    await expect(createGroupLink('g1', { expiresInDays: 1, maxUses: 1 })).rejects.toBeInstanceOf(
      OfflineWriteError,
    );
    expect(calls).toHaveLength(0);
  });
});

describe('joinGroup', () => {
  it('calls join_group_with_invite with the code as typed and parses the result', async () => {
    client.state.rpcResult = {
      data: { status: 'joined', group_id: 'g1', group_name: 'Trip' },
      error: null,
    };
    expect(await joinGroup('k7qm-2xra')).toEqual({
      status: 'joined',
      groupId: 'g1',
      groupName: 'Trip',
    });
    expect(client.state.rpcCalls).toEqual([
      { name: 'join_group_with_invite', args: { p_code: 'k7qm-2xra' } },
    ]);
  });

  it('passes a refusal through as a status', async () => {
    client.state.rpcResult = { data: { status: 'group_full' }, error: null };
    expect(await joinGroup('x')).toEqual({ status: 'group_full' });
  });

  it('throws the database error', async () => {
    client.state.rpcResult = { data: null, error: { message: 'nope' } };
    await expect(joinGroup('x')).rejects.toMatchObject({ message: 'nope' });
  });

  it('refuses offline before any request starts (it adds a member)', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    await expect(joinGroup('x')).rejects.toBeInstanceOf(OfflineWriteError);
    expect(client.state.rpcCalls).toHaveLength(0);
  });
});

describe('listGroupLinks', () => {
  it("reads one group's links from the table, parsed", async () => {
    client.state.selectResult = {
      data: [dbRow({ id: 'inv-9', group_id: 'g1', max_uses: 50 })],
      error: null,
    };
    const rows = await listGroupLinks('g1');
    const read = calls.find((c) => c.table === 'app_invites');
    expect(read?.op).toBe('select');
    expect(read?.filters).toContainEqual(['eq', 'group_id', 'g1']);
    expect(rows[0]).toMatchObject({ id: 'inv-9', groupId: 'g1', maxUses: 50 });
  });

  it('throws the database error', async () => {
    client.state.selectResult = { data: null, error: { message: 'nope' } };
    await expect(listGroupLinks('g1')).rejects.toMatchObject({ message: 'nope' });
  });
});

describe('claim of a group link', () => {
  it('names the group that was joined', async () => {
    client.state.rpcResult = {
      data: {
        inviter_id: 'u-rosa',
        inviter_name: 'Rosa',
        friended: false,
        group_id: 'g1',
        group_name: 'Trip',
      },
      error: null,
    };
    expect(await claim()).toEqual({
      inviterId: 'u-rosa',
      inviterName: 'Rosa',
      friended: false,
      groupId: 'g1',
      groupName: 'Trip',
    });
  });
});
