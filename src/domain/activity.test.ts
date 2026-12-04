import { describe, expect, it } from 'vitest';
import type { Event } from '@/schemas/event';
import type { Expense } from '@/schemas/expense';
import type { ExpenseGroup } from '@/schemas/group';
import type { Settlement } from '@/schemas/settlement';
import { deriveActivity, filterActivity, groupActivityByDay, type ActivityItem } from './activity';

/**
 * The derived feed (F6a, spec F6 §4.1): a pure function over rows the viewer can already read. Every timestamp is
 * built from LOCAL date parts so the day-grouping assertions hold in any time zone.
 */
const local = (month: number, day: number, hour = 12, minute = 0) =>
  new Date(2026, month - 1, day, hour, minute).toISOString();
const NOW = new Date(2026, 10, 15, 18, 0); // 15 Nov 2026, 18:00 local

const NAMES = { u1: 'Ana', u2: 'Beto', u3: 'Dani' };

function expense(over: Partial<Expense> & { id: string }): Expense {
  return {
    groupId: null,
    description: 'Taxi',
    amount: 24,
    currency: 'EUR',
    paidBy: 'u2',
    splitType: 'equal',
    splits: [],
    date: '2026-11-15',
    memberIds: ['u1', 'u2'],
    createdBy: 'u2',
    createdAt: local(11, 15, 14, 2),
    ...over,
  };
}

function settlement(over: Partial<Settlement> & { id: string }): Settlement {
  return {
    groupId: null,
    fromUserId: 'u3',
    toUserId: 'u1',
    amount: 47.25,
    currency: 'EUR',
    date: '2026-11-15',
    memberIds: ['u1', 'u3'],
    createdBy: 'u3',
    createdAt: local(11, 15, 9, 15),
    ...over,
  };
}

function event(over: Partial<Event> & { id: string }): Event {
  return {
    name: 'Lisbon trip',
    memberIds: ['u1', 'u2'],
    kind: 'event',
    createdBy: 'u1',
    createdAt: local(11, 10, 8, 0),
    ...over,
  };
}

function group(over: Partial<ExpenseGroup> & { id: string }): ExpenseGroup {
  return {
    name: 'Home',
    type: 'friends',
    currency: 'EUR',
    members: [],
    totalExpenses: 0,
    memberIds: ['u1', 'u2'],
    adminIds: ['u1'],
    createdBy: 'u1',
    createdAt: local(11, 1, 8, 0),
    ...over,
  } as ExpenseGroup;
}

const derive = (rows: Parameters<typeof deriveActivity>[0], opts = {}) =>
  deriveActivity(rows, NAMES, { now: NOW, ...opts });
const texts = (items: ActivityItem[]) => items.map((i) => i.text);

describe('deriveActivity: created entries', () => {
  it('names the creator, the amount at the currency decimals and where it happened', () => {
    const [item] = derive({
      expenses: [expense({ id: 'x1', groupId: 'g1' })],
      groups: [group({ id: 'g1', name: 'Lisbon trip', createdAt: local(11, 1) })],
    }).filter((i) => i.entity === 'expense');
    expect(item.text).toBe('Beto added Taxi · 24.00 EUR · Lisbon trip');
    expect(item.action).toBe('created');
    expect(item.actorId).toBe('u2');
    expect(item.at).toBe(local(11, 15, 14, 2));
  });

  it('shows money at the currency own decimals: JPY has none, never .toFixed(2)', () => {
    const [item] = derive({ expenses: [expense({ id: 'x1', amount: 1500, currency: 'JPY' })] });
    expect(item.text).toContain('1500 JPY');
    expect(item.text).not.toContain('1500.00');
  });

  it('words a settlement as "recorded a payment" (ADR 0014), never "paid"', () => {
    const [item] = derive({ settlements: [settlement({ id: 's1' })] }, { viewerId: 'u1' });
    expect(item.text).toBe('Dani recorded a payment · Dani → you · 47.25 EUR');
    expect(item.text).not.toMatch(/\bpaid\b/i);
  });

  it('says "you" for the viewer on either side and "You" as the actor', () => {
    const items = derive(
      {
        settlements: [settlement({ id: 's1', fromUserId: 'u1', toUserId: 'u3', createdBy: 'u1' })],
      },
      { viewerId: 'u1' },
    );
    expect(items[0].text).toBe('You recorded a payment · you → Dani · 47.25 EUR');
  });

  it('describes created events and groups', () => {
    const items = derive({ events: [event({ id: 'e1' })], groups: [group({ id: 'g1' })] });
    expect(texts(items)).toEqual(
      expect.arrayContaining(['Ana created the event Lisbon trip', 'Ana created the group Home']),
    );
  });

  it('renders an unknown uid as "Someone", never an id or "Unknown"', () => {
    const items = derive({
      expenses: [expense({ id: 'x1', createdBy: 'ghost' })],
      settlements: [settlement({ id: 's1', fromUserId: 'ghost2', createdBy: 'ghost3' })],
    });
    expect(texts(items)).toEqual(
      expect.arrayContaining([
        'Someone added Taxi · 24.00 EUR',
        'Someone recorded a payment · Someone → Ana · 47.25 EUR',
      ]),
    );
    expect(items.map((i) => i.text).join(' ')).not.toMatch(/ghost|unknown/i);
  });
});

describe('deriveActivity: edited entries', () => {
  const created = local(11, 15, 13, 0);
  const at = (minutes: number, seconds = 0) =>
    new Date(new Date(created).getTime() + minutes * 60_000 + seconds * 1000).toISOString();

  it('adds an edit only when updatedAt is MORE than one minute after createdAt', () => {
    const base = { id: 'x1', description: 'Dinner', createdAt: created };
    const exactly = derive({ expenses: [expense({ ...base, updatedAt: at(1) })] });
    expect(exactly.filter((i) => i.action === 'edited')).toHaveLength(0);

    const justOver = derive({ expenses: [expense({ ...base, updatedAt: at(1, 1) })] });
    expect(justOver.filter((i) => i.action === 'edited')).toHaveLength(1);

    const none = derive({ expenses: [expense(base)] });
    expect(none).toHaveLength(1);
  });

  it('has NO actor on an edit: "Dinner was edited"', () => {
    const items = derive({
      expenses: [
        expense({ id: 'x1', description: 'Dinner', createdAt: created, updatedAt: at(40) }),
      ],
    });
    const edited = items.find((i) => i.action === 'edited')!;
    expect(edited.text).toBe('Dinner was edited · 24.00 EUR');
    expect(edited.actorId).toBeNull();
    expect(edited.actor).toBeNull();
    expect(edited.at).toBe(at(40));
    // Ordered newest first: the edit above the creation.
    expect(items.map((i) => i.action)).toEqual(['edited', 'created']);
  });

  it('words edits of payments, events and groups without an actor', () => {
    const upd = (iso: string) => new Date(new Date(iso).getTime() + 3_600_000).toISOString();
    const s = settlement({ id: 's1' });
    const e = event({ id: 'e1' });
    const g = group({ id: 'g1' });
    const items = derive({
      settlements: [{ ...s, updatedAt: upd(s.createdAt) }],
      events: [{ ...e, updatedAt: upd(e.createdAt) }],
      groups: [{ ...g, updatedAt: upd(g.createdAt) }],
    });
    expect(texts(items.filter((i) => i.action === 'edited')).sort()).toEqual([
      'A payment was edited · Dani → Ana · 47.25 EUR',
      'The event Lisbon trip was edited',
      'The group Home was edited',
    ]);
    expect(items.filter((i) => i.action === 'edited').every((i) => i.actorId === null)).toBe(true);
  });

  it('never shows a delete: a row that is gone leaves no entry', () => {
    const before = derive({ expenses: [expense({ id: 'x1' }), expense({ id: 'x2' })] });
    const after = derive({ expenses: [expense({ id: 'x1' })] });
    expect(before).toHaveLength(2);
    expect(after).toHaveLength(1);
    expect(after.some((i) => /removed|deleted/i.test(i.text))).toBe(false);
  });

  it('skips a row whose createdAt is not a date instead of throwing', () => {
    expect(derive({ expenses: [expense({ id: 'x1', createdAt: 'garbage' })] })).toEqual([]);
  });
});

describe('deriveActivity: ordering and local-day grouping', () => {
  const rows = {
    expenses: [
      expense({ id: 'a', description: 'Late', createdAt: local(11, 15, 23, 59) }),
      expense({ id: 'b', description: 'Early', createdAt: local(11, 15, 0, 1) }),
      expense({ id: 'c', description: 'Yest', createdAt: local(11, 14, 23, 30) }),
      expense({ id: 'd', description: 'Older', createdAt: local(11, 3, 10, 0) }),
    ],
  };

  it('sorts newest first', () => {
    const items = derive(rows);
    expect(items.map((i) => i.entityId)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('groups by the LOCAL calendar day: 23:59 and 00:01 land on the same day, 23:30 the day before', () => {
    const days = groupActivityByDay(derive(rows));
    expect(days.map((d) => [d.day, d.items.length])).toEqual([
      ['2026-11-15', 2],
      ['2026-11-14', 1],
      ['2026-11-03', 1],
    ]);
  });

  it('labels days Today, Yesterday, then the date', () => {
    const days = groupActivityByDay(derive(rows));
    expect(days.map((d) => d.label)).toEqual(['Today', 'Yesterday', 'Nov 3, 2026']);
  });
});

describe('deriveActivity: the "new since" marker', () => {
  const rows = {
    expenses: [
      expense({ id: 'a', createdAt: local(11, 15, 14, 0) }),
      expense({ id: 'b', createdAt: local(11, 15, 10, 0) }),
    ],
  };

  it('marks only entries strictly after since', () => {
    const items = derive(rows, { since: local(11, 15, 12, 0) });
    expect(items.map((i) => [i.entityId, i.isNew])).toEqual([
      ['a', true],
      ['b', false],
    ]);
  });

  it('marks nothing on a first visit (no marker) or an unreadable one', () => {
    expect(derive(rows).some((i) => i.isNew)).toBe(false);
    expect(derive(rows, { since: null }).some((i) => i.isNew)).toBe(false);
    expect(derive(rows, { since: 'not a date' }).some((i) => i.isNew)).toBe(false);
  });
});

describe('filterActivity', () => {
  const items = derive({
    groups: [group({ id: 'g1', name: 'Home' })],
    events: [event({ id: 'e1' })],
    expenses: [
      expense({ id: 'x1', groupId: 'g1', description: 'In group' }),
      expense({ id: 'x2', eventId: 'e1', description: 'In event' }),
      expense({ id: 'x3', description: 'Loose' }),
    ],
    settlements: [settlement({ id: 's1', groupId: 'g1' })],
  });

  it('All keeps everything', () => {
    expect(filterActivity(items, 'all')).toHaveLength(items.length);
  });

  it('Payments keeps only settlements', () => {
    expect(filterActivity(items, 'payments').map((i) => i.entity)).toEqual(['settlement']);
  });

  it('Groups keeps what belongs to a group, Events what belongs to an event', () => {
    expect(
      filterActivity(items, 'groups')
        .map((i) => i.entityId)
        .sort(),
    ).toEqual(['g1', 's1', 'x1']);
    expect(
      filterActivity(items, 'events')
        .map((i) => i.entityId)
        .sort(),
    ).toEqual(['e1', 'x2']);
  });

  it('a scope keeps the container itself and the rows inside it', () => {
    expect(
      filterActivity(items, 'all', { kind: 'group', id: 'g1' })
        .map((i) => i.entityId)
        .sort(),
    ).toEqual(['g1', 's1', 'x1']);
    expect(
      filterActivity(items, 'all', { kind: 'event', id: 'e1' })
        .map((i) => i.entityId)
        .sort(),
    ).toEqual(['e1', 'x2']);
  });

  it('combines a filter with a scope', () => {
    expect(
      filterActivity(items, 'payments', { kind: 'group', id: 'g1' }).map((i) => i.entityId),
    ).toEqual(['s1']);
  });
});
