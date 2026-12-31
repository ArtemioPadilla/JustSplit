import { describe, expect, it } from 'vitest';
import { resolveDataBackend, resolveGroupsConsent } from './backend';
import { FakeHub } from './fake-groups';
import { HubStorageAdapter, HubUnsupportedError, fromMinor, toMinor } from './hub-storage-adapter';

const CONSENT = { noticeVersion: 'groups-test', noticeSha256: 'a'.repeat(64) };

/** One JustSplit session per person, each with its own app user id, on one shared fake hub. */
function setup() {
  const hub = new FakeHub();
  const session = (account: string, uid: string) =>
    new HubStorageAdapter({
      client: async () => hub.client(account),
      selfId: () => uid,
      consent: CONSENT,
      timeZone: () => 'America/Mexico_City',
      maxAgeMs: 0,
    });
  return { hub, ana: session('acct-ana', 'uid-ana'), beto: session('acct-beto', 'uid-beto') };
}

async function groupWithBeto(ana: HubStorageAdapter, beto: HubStorageAdapter, hub: FakeHub) {
  await ana.setDocument('expense_groups', 'js-g1', {
    name: 'Depa',
    type: 'family',
    currency: 'MXN',
    description: 'Gastos de la casa',
    members: [{ userId: 'uid-ana', displayName: 'Ana', role: 'admin', joinedAt: '2026-12-26' }],
    memberIds: ['uid-ana'],
    adminIds: ['uid-ana'],
    createdBy: 'uid-ana',
  });
  const hubGroup = [...hub.groups.values()][0];
  await hub
    .client('acct-beto')
    .join({ token: `token:${hubGroup.id}`, label: 'Beto', consent: CONSENT });
  expect((await beto.query('expense_groups', [])).data).toHaveLength(1);
  return { hubGroup };
}

describe('backend switch', () => {
  it('is supabase unless the build says hub', () => {
    expect(resolveDataBackend(undefined)).toBe('supabase');
    expect(resolveDataBackend('hub')).toBe('hub');
    expect(resolveDataBackend('HUB ')).toBe('supabase');
  });
  it('has no groups notice until both values are real', () => {
    expect(resolveGroupsConsent(undefined, undefined)).toBeNull();
    expect(resolveGroupsConsent('v1', 'xyz')).toBeNull();
    expect(resolveGroupsConsent('v1', 'A'.repeat(64))).toEqual({
      noticeVersion: 'v1',
      noticeSha256: 'a'.repeat(64),
    });
  });
});

describe('money', () => {
  it('converts without rounding', () => {
    expect(toMinor(12.5, 'MXN')).toBe(1250);
    expect(toMinor(33.33, 'USD')).toBe(3333);
    expect(toMinor(1000, 'JPY')).toBe(1000);
    expect(() => toMinor(100.5, 'JPY')).toThrow(RangeError);
    expect(() => toMinor(0.005, 'USD')).toThrow(RangeError);
    expect(fromMinor(1250, 'MXN')).toBe(12.5);
  });
});

describe('HubStorageAdapter', () => {
  it("creates a group under JustSplit's own id, with the creator as admin", async () => {
    const { hub, ana, beto } = setup();
    await groupWithBeto(ana, beto, hub);
    const g = await ana.getDocument<Record<string, unknown>>('expense_groups', 'js-g1');
    expect(g).toMatchObject({
      id: 'js-g1',
      name: 'Depa',
      type: 'family',
      description: 'Gastos de la casa',
      currency: 'MXN',
      adminIds: ['uid-ana'],
      createdBy: 'uid-ana',
    });
    // The hub never stores an app user id.
    expect(JSON.stringify([...hub.groups.values()])).not.toContain('uid-ana');
  });

  it('shows each person as themselves and the others by their member id in that group', async () => {
    const { hub, ana, beto } = setup();
    const { hubGroup } = await groupWithBeto(ana, beto, hub);
    const [anaMember, betoMember] = hubGroup.members.map((m) => m.memberId);
    expect(
      (await ana.getDocument<Record<string, unknown>>('expense_groups', 'js-g1'))!.memberIds,
    ).toEqual(['uid-ana', betoMember]);
    expect(
      (await beto.getDocument<Record<string, unknown>>('expense_groups', 'js-g1'))!.memberIds,
    ).toEqual([anaMember, 'uid-beto']);
    expect(
      (
        await beto.query('expense_groups', [
          { field: 'memberIds', operator: 'array-contains', value: 'uid-beto' },
        ])
      ).data,
    ).toHaveLength(1);
  });

  it('writes an expense as refs in minor units and reads it back the same', async () => {
    const { hub, ana, beto } = setup();
    const { hubGroup } = await groupWithBeto(ana, beto, hub);
    const betoMember = hubGroup.members[1].memberId;
    await ana.setDocument('expenses', 'js-e1', {
      groupId: 'js-g1',
      description: 'Súper',
      amount: 100,
      currency: 'MXN',
      paidBy: 'uid-ana',
      splitType: 'exact',
      splits: [
        { userId: 'uid-ana', amount: 33.33 },
        { userId: betoMember, amount: 66.67 },
      ],
      date: '2026-12-26',
      category: 'food',
      tags: ['casa'],
      memberIds: ['uid-ana', betoMember],
      createdBy: 'uid-ana',
    });
    const rec = hubGroup.records[0];
    expect(rec.type).toBe('expense');
    expect(rec.data).toEqual({
      clientId: 'js-e1',
      description: 'Súper',
      currency: 'MXN',
      splitType: 'exact',
      date: '2026-12-26',
      category: 'food',
      tags: ['casa'],
    });
    expect(rec.refs.map((r) => [r.role, r.amount])).toEqual(
      expect.arrayContaining([
        ['payer', 10000],
        ['share', 3333],
        ['share', 6667],
      ]),
    );

    const seenByBeto = await beto.getDocument<Record<string, unknown>>('expenses', 'js-e1');
    expect(seenByBeto).toMatchObject({
      id: 'js-e1',
      groupId: 'js-g1',
      amount: 100,
      paidBy: hubGroup.members[0].memberId,
      createdBy: hubGroup.members[0].memberId,
    });
    expect(
      (seenByBeto!.splits as Array<{ userId: string; amount: number }>).find(
        (s) => s.userId === 'uid-beto',
      )!.amount,
    ).toBe(66.67);
    expect(
      (await beto.query('expenses', [{ field: 'groupId', operator: '==', value: 'js-g1' }])).data,
    ).toHaveLength(1);
  });

  it('a retried create writes once', async () => {
    const { hub, ana, beto } = setup();
    const { hubGroup } = await groupWithBeto(ana, beto, hub);
    const row = {
      groupId: 'js-g1',
      fromUserId: 'uid-ana',
      toUserId: hubGroup.members[1].memberId,
      amount: 50,
      currency: 'MXN',
      date: '2026-12-26',
      createdBy: 'uid-ana',
      memberIds: [],
    };
    await ana.setDocument('settlements', 'js-s1', row);
    await ana.setDocument('settlements', 'js-s1', row);
    expect(hubGroup.records.filter((r) => r.type === 'settlement')).toHaveLength(1);
    expect(await ana.getDocument('settlements', 'js-s1')).toMatchObject({
      fromUserId: 'uid-ana',
      amount: 50,
      method: null,
    });
  });

  it('updates with If-Match and deletes by annulling', async () => {
    const { hub, ana, beto } = setup();
    await groupWithBeto(ana, beto, hub);
    await ana.setDocument('expenses', 'js-e2', {
      groupId: 'js-g1',
      description: 'Taxi',
      amount: 10,
      currency: 'MXN',
      paidBy: 'uid-ana',
      splitType: 'equal',
      splits: [{ userId: 'uid-ana', amount: 10 }],
      date: '2026-12-26',
      memberIds: ['uid-ana'],
      createdBy: 'uid-ana',
    });
    expect(
      (
        await ana.updateDocument('expenses', 'js-e2', {
          description: 'Taxi al aeropuerto',
          amount: 12,
        })
      ).success,
    ).toBe(true);
    const rec = [...hub.groups.values()][0].records[0];
    expect(rec.version).toBe(2);
    expect(await ana.getDocument('expenses', 'js-e2')).toMatchObject({
      description: 'Taxi al aeropuerto',
      amount: 12,
    });

    expect((await ana.deleteDocument('expenses', 'js-e2')).success).toBe(true);
    expect(rec.data.voided).toBe(true);
    expect(await ana.getDocument('expenses', 'js-e2')).toBeNull();
    expect((await ana.updateDocument('expenses', 'js-e2', { amount: 1 })).success).toBe(false);
  });

  it('links an expense to an event of the same group', async () => {
    const { hub, ana, beto } = setup();
    await groupWithBeto(ana, beto, hub);
    await ana.setDocument('events', 'js-ev1', {
      groupId: 'js-g1',
      name: 'Viaje',
      kind: 'trip',
      startDate: '2026-12-27',
      memberIds: ['uid-ana'],
      createdBy: 'uid-ana',
    });
    await ana.setDocument('expenses', 'js-e3', {
      groupId: 'js-g1',
      eventId: 'js-ev1',
      description: 'Gas',
      amount: 5,
      currency: 'MXN',
      paidBy: 'uid-ana',
      splitType: 'equal',
      splits: [{ userId: 'uid-ana', amount: 5 }],
      date: '2026-12-27',
      memberIds: ['uid-ana'],
      createdBy: 'uid-ana',
    });
    const g = [...hub.groups.values()][0];
    expect(g.records.find((r) => r.type === 'expense')!.data.eventId).toBe(
      g.records.find((r) => r.type === 'event')!.id,
    );
    expect(await ana.getDocument('expenses', 'js-e3')).toMatchObject({ eventId: 'js-ev1' });
    expect(
      (await ana.query('events', [{ field: 'groupId', operator: '==', value: 'js-g1' }])).data[0],
    ).toMatchObject({ id: 'js-ev1', name: 'Viaje', kind: 'trip' });
  });

  it('refuses what the Hub cannot hold yet, and never invents a notice', async () => {
    const { hub, ana, beto } = setup();
    await groupWithBeto(ana, beto, hub);
    await expect(ana.query('friendships', [])).rejects.toThrow(HubUnsupportedError);
    await expect(
      ana.setDocument('expenses', 'x1', {
        groupId: null,
        description: 'a',
        amount: 1,
        currency: 'MXN',
        paidBy: 'uid-ana',
        splitType: 'equal',
        splits: [],
        date: '2026-12-26',
      }),
    ).rejects.toThrow(/without a group/);
    await expect(
      ana.setDocument('expenses', 'x2', {
        groupId: 'js-g1',
        description: 'a',
        amount: 1,
        currency: 'MXN',
        paidBy: 'uid-ana',
        splitType: 'equal',
        splits: [{ userId: 'someone-else', amount: 1 }],
        date: '2026-12-26',
      }),
    ).rejects.toThrow(/not a member/);
    await expect(
      ana.setDocument('expenses', 'x3', {
        groupId: 'js-g1',
        description: 'a',
        amount: 1,
        currency: 'MXN',
        paidBy: 'uid-ana',
        splitType: 'exact',
        splits: [],
        date: '2026-12-26',
        items: [{ name: 'x' }],
      }),
    ).rejects.toThrow(/itemized/);

    const noNotice = new HubStorageAdapter({
      client: async () => hub.client('acct-cata'),
      selfId: () => 'uid-cata',
      consent: null,
      maxAgeMs: 0,
    });
    await expect(
      noNotice.setDocument('expense_groups', 'g2', {
        name: 'X',
        currency: 'MXN',
        members: [],
        memberIds: ['uid-cata'],
        adminIds: [],
      }),
    ).rejects.toThrow(/notice/);
    expect(hub.groups.size).toBe(1);
  });

  it('deleting a group leaves it; the last one out ends it', async () => {
    const { hub, ana, beto } = setup();
    await groupWithBeto(ana, beto, hub);
    await beto.deleteDocument('expense_groups', 'js-g1');
    expect(await beto.getDocument('expense_groups', 'js-g1')).toBeNull();
    expect(await ana.getDocument('expense_groups', 'js-g1')).not.toBeNull();
    await ana.deleteDocument('expense_groups', 'js-g1');
    expect([...hub.groups.values()][0].ended).toBe(true);
  });

  it('live queries emit now and again on each poll, and stop on unsubscribe', async () => {
    const { hub, ana, beto } = setup();
    await groupWithBeto(ana, beto, hub);
    const seen: number[] = [];
    const live = new HubStorageAdapter({
      client: async () => hub.client('acct-ana'),
      selfId: () => 'uid-ana',
      consent: CONSENT,
      maxAgeMs: 0,
      pollMs: 5,
    });
    const stop = live.subscribeToQuery('expense_groups', [], (rows) => seen.push(rows.length));
    await new Promise((r) => setTimeout(r, 30));
    stop();
    const count = seen.length;
    await new Promise((r) => setTimeout(r, 20));
    expect(count).toBeGreaterThan(1);
    expect(seen.length).toBe(count);
    expect(seen.every((n) => n === 1)).toBe(true);
  });
});

describe('LazyHubAdapter', () => {
  it('loads the hub code on first use and delegates to it', async () => {
    const { LazyHubAdapter } = await import('./lazy-hub-adapter');
    const hub = new FakeHub();
    const lazy = new LazyHubAdapter({
      client: async () => hub.client('acct-ana'),
      selfId: () => 'uid-ana',
      consent: CONSENT,
      maxAgeMs: 0,
      pollMs: 5,
    });
    await lazy.setDocument('expense_groups', 'js-g9', {
      name: 'X',
      currency: 'MXN',
      members: [],
      memberIds: ['uid-ana'],
      adminIds: [],
    });
    expect(await lazy.getDocument('expense_groups', 'js-g9')).toMatchObject({
      id: 'js-g9',
      name: 'X',
    });
    const rows: number[] = [];
    const stop = lazy.subscribeToQuery('expense_groups', [], (r) => rows.push(r.length));
    await new Promise((r) => setTimeout(r, 20));
    stop();
    expect(rows[0]).toBe(1);
  });
});

describe('hub invites', () => {
  it('a member invites, the invite lets one person join under their own name, then it is spent', async () => {
    const hub = new FakeHub();
    const ana = new HubStorageAdapter({
      client: async () => hub.client('acct-ana'),
      selfId: () => 'uid-ana',
      consent: CONSENT,
      maxAgeMs: 0,
    });
    const cata = new HubStorageAdapter({
      client: async () => hub.client('acct-cata'),
      selfId: () => 'uid-cata',
      consent: CONSENT,
      maxAgeMs: 0,
    });
    await ana.setDocument('expense_groups', 'js-g1', {
      name: 'Depa',
      currency: 'MXN',
      members: [],
      memberIds: ['uid-ana'],
      adminIds: [],
    });
    const inv = await ana.createInvite('js-g1', 30);
    expect(inv.token).toMatch(/^token:/);
    expect(await cata.joinWithToken(inv.token, '  Cata  ')).toEqual({
      groupId: 'js-g1',
      groupName: 'Depa',
    });
    expect([...hub.groups.values()][0].members.map((m) => m.label)).toEqual(['Yo', 'Cata']);
    expect(await cata.joinWithToken('token:nope', 'Cata')).toBeNull();
  });
  it('joining needs the groups notice too', async () => {
    const hub = new FakeHub();
    const noNotice = new HubStorageAdapter({
      client: async () => hub.client('acct-x'),
      selfId: () => 'uid-x',
      consent: null,
      maxAgeMs: 0,
    });
    await expect(noNotice.joinWithToken('token:grp-1', 'X')).rejects.toThrow(/notice/);
  });
});
