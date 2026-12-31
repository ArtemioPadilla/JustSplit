import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { $user } from '@/stores/session';

/**
 * Plan B21f (risk:high, tdd-tier:strict). Behaviour contracts:
 *
 * 1. An edit of a row that no longer exists (deleted elsewhere, or hidden by
 *    RLS) is a typed NotFound error, never a "saved" result: `updateDocument`
 *    reports `success: false`, and every `repos.*.update` has to look at it.
 * 2. An edit made from a stale copy is refused with a typed conflict error
 *    instead of silently overwriting someone else's change: the caller passes
 *    the `updatedAt` it loaded, and the repo compares it with a fresh read.
 * 3. Recording a payment (and creating a group or event) is idempotent per
 *    caller-supplied id: a retry after a lost response yields ONE row.
 */
vi.mock('@/lib/data/adapter', async () => {
  const { createMemoryAdapter } = await import('@/tests/memory-adapter');
  return { storageAdapter: createMemoryAdapter() };
});

const expenses = await import('./expenses');
const groups = await import('./groups');
const friendships = await import('./friendships');
const settlements = await import('./settlements');
const events = await import('./events');
const { storageAdapter } = await import('@/lib/data/adapter');

function signIn(uid: string) {
  $user.set({ uid, email: null, displayName: null, photoURL: null, emailVerified: true });
}

const EXPENSE = {
  groupId: null as string | null,
  description: 'Dinner',
  amount: 90,
  currency: 'USD',
  paidBy: 'ana',
  splitType: 'equal' as const,
  splits: [
    { userId: 'ana', amount: 45 },
    { userId: 'beto', amount: 45 },
  ],
  date: '2026-09-28',
  memberIds: ['ana', 'beto'],
  createdBy: 'ana',
};

const GROUP = {
  name: 'Roomies',
  type: 'community' as const,
  currency: 'USD',
  members: [
    {
      userId: 'ana',
      displayName: 'Ana',
      role: 'admin' as const,
      joinedAt: '2026-09-28T00:00:00.000Z',
    },
  ],
  totalExpenses: 0,
  memberIds: ['ana'],
  adminIds: ['ana'],
  createdBy: 'ana',
};

const PAY = {
  fromUserId: 'beto',
  toUserId: 'ana',
  amount: 20,
  currency: 'USD',
  date: '2026-09-29',
};

beforeEach(() => signIn('beto'));
afterEach(() => {
  $user.set(null);
  vi.restoreAllMocks();
});

describe('update of a row that no longer exists', () => {
  it('expenses.update throws ExpenseNotFoundError', async () => {
    await expect(expenses.update('gone', { description: 'x' })).rejects.toBeInstanceOf(
      expenses.ExpenseNotFoundError,
    );
  });

  it('groups.update throws GroupNotFoundError', async () => {
    await expect(groups.update('gone', { name: 'x' })).rejects.toBeInstanceOf(
      groups.GroupNotFoundError,
    );
  });

  it('friendships.update throws FriendshipNotFoundError', async () => {
    await expect(friendships.update('gone', { status: 'accepted' })).rejects.toBeInstanceOf(
      friendships.FriendshipNotFoundError,
    );
  });
});

describe('update from a stale copy', () => {
  it('expenses.update refuses with ExpenseConflictError when updatedAt moved, and writes nothing', async () => {
    const created = await expenses.create(EXPENSE);
    await storageAdapter!.updateDocument('expenses', created.id, {
      description: 'by A',
      updatedAt: '2030-01-01T00:00:00.000Z',
    });

    const stale = created.updatedAt;
    await expect(
      expenses.update(created.id, { amount: 99 }, { expectedUpdatedAt: stale }),
    ).rejects.toBeInstanceOf(expenses.ExpenseConflictError);
    expect((await expenses.get(created.id))?.amount).toBe(90);
  });

  it('expenses.update applies the patch when the copy is current', async () => {
    const created = await expenses.create(EXPENSE);
    const updated = await expenses.update(
      created.id,
      { amount: 99 },
      { expectedUpdatedAt: created.updatedAt },
    );
    expect(updated?.amount).toBe(99);
  });

  it('expenses.update without expectedUpdatedAt keeps the unconditional behaviour', async () => {
    const created = await expenses.create(EXPENSE);
    await storageAdapter!.updateDocument('expenses', created.id, {
      updatedAt: '2030-01-01T00:00:00.000Z',
    });
    expect((await expenses.update(created.id, { amount: 5 }))?.amount).toBe(5);
  });

  it('groups.update refuses with GroupConflictError when updatedAt moved', async () => {
    const created = await groups.create(GROUP);
    await storageAdapter!.updateDocument('expense_groups', created.id, {
      updatedAt: '2030-01-01T00:00:00.000Z',
    });
    await expect(
      groups.update(created.id, { name: 'B' }, { expectedUpdatedAt: created.updatedAt }),
    ).rejects.toBeInstanceOf(groups.GroupConflictError);
    expect((await groups.get(created.id))?.name).toBe('Roomies');
  });
});

describe('idempotent creation by caller-supplied id', () => {
  it('settle with the same id twice leaves exactly one settlement', async () => {
    const first = await settlements.settle({ ...PAY, id: 'pay-1' });
    const second = await settlements.settle({ ...PAY, id: 'pay-1' });
    expect(second.id).toBe(first.id);
    expect(first.id).toBe('pay-1');
    expect(await settlements.listVisible()).toHaveLength(1);
  });

  it('a retry whose insert is rejected as already existing returns the row that the first attempt wrote', async () => {
    const first = await settlements.settle({ ...PAY, id: 'pay-2' });
    // The database's answer to a second insert of the same primary key.
    vi.spyOn(storageAdapter!, 'setDocument').mockRejectedValueOnce(
      new Error('duplicate key value violates unique constraint'),
    );
    const retry = await settlements.settle({ ...PAY, id: 'pay-2' });
    expect(retry).toEqual(first);
  });

  it('a failed insert with no row behind it still fails', async () => {
    vi.spyOn(storageAdapter!, 'setDocument').mockRejectedValueOnce(new Error('network'));
    await expect(settlements.settle({ ...PAY, id: 'pay-3' })).rejects.toThrow('network');
  });

  it('without an id every call is a new payment (the id is generated)', async () => {
    const a = await settlements.settle(PAY);
    const b = await settlements.settle(PAY);
    expect(a.id).not.toBe(b.id);
  });

  it('groups.create and events.create accept an id and are idempotent on it', async () => {
    signIn('ana');
    const g1 = await groups.create(GROUP, { id: 'grp-1' });
    const g2 = await groups.create(GROUP, { id: 'grp-1' });
    expect(g1.id).toBe('grp-1');
    expect(g2.id).toBe('grp-1');

    const input = { name: 'Trip', kind: 'trip', memberIds: ['ana'], createdBy: 'ana' };
    const e1 = await events.create(input, { id: 'evt-1' });
    const e2 = await events.create(input, { id: 'evt-1' });
    expect(e1.id).toBe('evt-1');
    expect(e2.id).toBe('evt-1');
  });
});
