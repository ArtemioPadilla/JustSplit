import { describe, expect, it, vi } from 'vitest';

/**
 * Plan B5a: `src/lib/data/repos/*` are plain async functions over the
 * `StorageAdapter` interface, Zod-validated (plan B3). Mocking
 * `@/lib/data/adapter` swaps in the in-memory adapter (one shared instance
 * for the whole file — every collection's ids below are distinct enough to
 * not collide) so these tests never touch Supabase.
 */
vi.mock('@/lib/data/adapter', async () => {
  const { createMemoryAdapter } = await import('@/tests/memory-adapter');
  return { storageAdapter: createMemoryAdapter() };
});

const groups = await import('./groups');
const expenses = await import('./expenses');
const settlements = await import('./settlements');
const events = await import('./events');
const friendships = await import('./friendships');

describe('repos.groups', () => {
  it('create validates the write-input schema, then get() rehydrates it with server timestamps', async () => {
    const created = await groups.create({
      name: 'Roomies',
      type: 'community',
      currency: 'MXN',
      members: [
        { userId: 'u1', displayName: 'Ada', role: 'admin', joinedAt: '2026-09-28T00:00:00.000Z' },
      ],
      totalExpenses: 0,
      memberIds: ['u1'],
      adminIds: ['u1'],
      createdBy: 'u1',
    });
    expect(created.name).toBe('Roomies');
    expect(created.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const fetched = await groups.get(created.id);
    expect(fetched).toEqual(created);
  });

  it('listForUser queries memberIds array-contains uid (ADR 0002 canonical query)', async () => {
    const g = await groups.create({
      name: 'Trip fund',
      type: 'friends',
      currency: 'MXN',
      members: [],
      totalExpenses: 0,
      memberIds: ['listforuser-u1'],
      adminIds: ['listforuser-u1'],
      createdBy: 'listforuser-u1',
    });
    const list = await groups.listForUser('listforuser-u1');
    expect(list.map((x) => x.id)).toContain(g.id);
  });

  it('update() is a partial patch', async () => {
    const g = await groups.create({
      name: 'Before',
      type: 'friends',
      currency: 'MXN',
      members: [],
      totalExpenses: 0,
      memberIds: ['u1'],
      adminIds: ['u1'],
      createdBy: 'u1',
    });
    const updated = await groups.update(g.id, { name: 'After' });
    expect(updated?.name).toBe('After');
    expect(updated?.currency).toBe('MXN');
  });

  // `remove()`'s own preflights (admin-only via `requireUid()`, the
  // no-group friendship-invariant check, honest post-write verification —
  // plan B12, ADR 0002 amendment) have their own dedicated suite,
  // `groups.remove.test.ts`, including its happy path; this file's generic
  // CRUD smoke coverage stops at `create`/`listForUser`/`update` above.
});

describe('repos.expenses', () => {
  const base = {
    groupId: null as string | null,
    description: 'Tacos',
    amount: 100,
    currency: 'MXN',
    paidBy: 'u1',
    splitType: 'equal' as const,
    splits: [{ userId: 'u1', amount: 100 }],
    date: '2026-09-28',
    memberIds: ['u1'],
    createdBy: 'u1',
    eventId: 'trip-1',
  };

  it('create + get roundtrip, including eventId (the event_id column since B2d, ADR 0013)', async () => {
    const created = await expenses.create(base);
    const fetched = await expenses.get(created.id);
    expect(fetched).toMatchObject({ description: 'Tacos', eventId: 'trip-1' });
  });

  it(
    'update() merges an overflow-key patch into extra without erasing other overflow keys — ' +
      'a settledAt update leaves eventId intact (deferred B3 test, plan B5a)',
    async () => {
      const created = await expenses.create(base);
      const updated = await expenses.update(created.id, { settledAt: '2026-09-28T00:00:00.000Z' });
      expect(updated).toMatchObject({ eventId: 'trip-1', settledAt: '2026-09-28T00:00:00.000Z' });
    },
  );

  it("listVisible() applies no filter of its own: visibility is RLS's job (ADR 0013), so a group/event row that never names the viewer is included", async () => {
    expect(expenses.visibleFilters()).toEqual([]);
    const namesSomeoneElse = await expenses.create({
      ...base,
      memberIds: ['someone-else'],
      paidBy: 'someone-else',
      createdBy: 'someone-else',
      splits: [{ userId: 'someone-else', amount: 100 }],
      groupId: 'g-visible',
    });
    const all = await expenses.listVisible();
    expect(all.map((x) => x.id)).toContain(namesSomeoneElse.id);
  });

  it('listForGroup and listForEvent use the canonical groupId==id / eventId==id queries (ADR 0002)', async () => {
    const grouped = await expenses.create({ ...base, groupId: 'g1', eventId: undefined });
    const eventScoped = await expenses.create({ ...base, eventId: 'trip-2' });

    const byGroup = await expenses.listForGroup('g1');
    expect(byGroup.map((x) => x.id)).toEqual([grouped.id]);

    const byEvent = await expenses.listForEvent('trip-2');
    expect(byEvent.map((x) => x.id)).toEqual([eventScoped.id]);
  });
});

describe('repos.settlements', () => {
  it('visibleFilters() is empty and listVisible() returns every row the adapter lets the viewer see (ADR 0013)', async () => {
    expect(settlements.visibleFilters()).toEqual([]);
    const s = await settlements.create({
      groupId: 'g-visible',
      fromUserId: 'x1',
      toUserId: 'x2',
      amount: 5,
      currency: 'MXN',
      date: '2026-09-28',
      memberIds: ['x1', 'x2'],
      createdBy: 'x1',
    });
    expect((await settlements.listVisible()).map((x) => x.id)).toContain(s.id);
  });

  it('create + get roundtrip; settlements are immutable (no update export, D10)', async () => {
    const created = await settlements.create({
      groupId: null,
      fromUserId: 'u2',
      toUserId: 'u1',
      amount: 50,
      currency: 'MXN',
      date: '2026-09-28',
      memberIds: ['u1', 'u2'],
      createdBy: 'u2',
    });
    expect(await settlements.get(created.id)).toMatchObject({ fromUserId: 'u2', toUserId: 'u1' });
    expect((settlements as Record<string, unknown>).update).toBeUndefined();
  });
});

describe('repos.events', () => {
  it('create + get roundtrip, including the kind column', async () => {
    const created = await events.create({
      name: 'Cancun',
      memberIds: ['u1'],
      kind: 'trip',
      createdBy: 'u1',
    });
    expect(await events.get(created.id)).toMatchObject({ name: 'Cancun', kind: 'trip' });
  });

  it('create + get roundtrip for a bare event: empty columns come back absent, not null (plan B11b)', async () => {
    const created = await events.create({
      name: 'Bare',
      memberIds: ['u1'],
      kind: 'event',
      createdBy: 'u1',
    });
    const fetched = await events.get(created.id);
    expect(fetched?.description).toBeUndefined();
    expect(fetched?.endDate).toBeUndefined();
  });

  it('update() applies a partial patch and re-reads the row (plan B11b)', async () => {
    const created = await events.create({
      name: 'Before',
      description: 'Old',
      endDate: '2026-06-08',
      memberIds: ['u1'],
      kind: 'event',
      createdBy: 'u1',
    });
    const updated = await events.update(created.id, { name: 'After' });
    expect(updated).toMatchObject({ name: 'After', description: 'Old', endDate: '2026-06-08' });
  });

  it('update() clears a column with null and reads it back as absent', async () => {
    const created = await events.create({
      name: 'Clear me',
      description: 'Old',
      endDate: '2026-06-08',
      memberIds: ['u1'],
      kind: 'event',
      createdBy: 'u1',
    });
    const updated = await events.update(created.id, { description: null, endDate: null });
    expect(updated?.description).toBeUndefined();
    expect(updated?.endDate).toBeUndefined();
  });

  it('update() refuses a key an edit must never send (createdBy is immutable) and leaves the row untouched', async () => {
    const created = await events.create({
      name: 'Keep',
      memberIds: ['u1'],
      kind: 'event',
      createdBy: 'u1',
    });
    await expect(
      events.update(created.id, { createdBy: 'someone-else' } as never),
    ).rejects.toThrow();
    expect(await events.get(created.id)).toMatchObject({ createdBy: 'u1' });
  });

  it('update() throws EventNotFoundError when the row is gone or hidden, instead of reporting a write that never happened', async () => {
    await expect(events.update('no-such-event', { name: 'Ghost' })).rejects.toBeInstanceOf(
      events.EventNotFoundError,
    );
  });

  it('listForGroup uses groupId == id', async () => {
    const e = await events.create({
      name: 'Team offsite',
      groupId: 'g1',
      memberIds: ['u1'],
      kind: 'event',
      createdBy: 'u1',
    });
    const list = await events.listForGroup('g1');
    expect(list.map((x) => x.id)).toContain(e.id);
  });
});

describe('repos.friendships', () => {
  it('create + get roundtrip; listForUser uses users array-contains uid', async () => {
    const f = await friendships.create({
      users: ['u1', 'friend-u2'],
      status: 'pending',
      requestedBy: 'u1',
    });
    expect(await friendships.get(f.id)).toMatchObject({ status: 'pending' });
    const list = await friendships.listForUser('friend-u2');
    expect(list.map((x) => x.id)).toContain(f.id);
  });

  it('update() changes status to accepted or rejected', async () => {
    const f = await friendships.create({
      users: ['u3', 'u4'],
      status: 'pending',
      requestedBy: 'u3',
    });
    const accepted = await friendships.update(f.id, { status: 'accepted' });
    expect(accepted?.status).toBe('accepted');

    const g = await friendships.create({
      users: ['u5', 'u6'],
      status: 'pending',
      requestedBy: 'u5',
    });
    const rejected = await friendships.update(g.id, { status: 'rejected' });
    expect(rejected?.status).toBe('rejected');
  });

  it('remove() deletes the row (plan B13: Cancel by the requester, or Remove by either party)', async () => {
    const f = await friendships.create({
      users: ['u7', 'u8'],
      status: 'pending',
      requestedBy: 'u7',
    });
    await friendships.remove(f.id);
    expect(await friendships.get(f.id)).toBeNull();
  });

  describe('existsForPair / request (plan B13, ADR 0006 "duplicate pair" mapping)', () => {
    it('existsForPair is false with no row between the two users, true once one exists in either direction', async () => {
      expect(await friendships.existsForPair('u9', 'u10')).toBe(false);
      await friendships.create({ users: ['u9', 'u10'], status: 'pending', requestedBy: 'u9' });
      expect(await friendships.existsForPair('u9', 'u10')).toBe(true);
      expect(await friendships.existsForPair('u10', 'u9')).toBe(true);
    });

    it('request() creates a pending row requested by the caller', async () => {
      const f = await friendships.request('u11', 'u12');
      expect(f).toMatchObject({ users: ['u11', 'u12'], status: 'pending', requestedBy: 'u11' });
    });

    it('request() throws FriendshipAlreadyExistsError for a pair that already has a row, in either direction', async () => {
      await friendships.request('u13', 'u14');
      await expect(friendships.request('u13', 'u14')).rejects.toBeInstanceOf(
        friendships.FriendshipAlreadyExistsError,
      );
      await expect(friendships.request('u14', 'u13')).rejects.toBeInstanceOf(
        friendships.FriendshipAlreadyExistsError,
      );
    });
  });
});
