import { describe, expect, it } from 'vitest';
import type { Event } from '@/schemas/event';
import type { Expense } from '@/schemas/expense';
import { paidByTotals, shareByCategory, tripDaily, monthlyShare } from './insights';
import {
  INSIGHTS_PERIODS,
  filterExpenses,
  periodRange,
  ratesAsOf,
  summarizeInsights,
  totalShare,
} from './insights-view';

/**
 * F9b view helpers: period ranges, scope filtering and the one `summarizeInsights` the page renders. The maths are
 * F9a's (`insights.ts`); these tests pin that the page's numbers ARE F9a's outputs on the same fixtures.
 */
const NOW = new Date(2026, 10, 15); // 15 Nov 2026, local

function expense(over: Partial<Expense> & { id: string }): Expense {
  return {
    groupId: null,
    description: 'x',
    amount: 100,
    currency: 'USD',
    paidBy: 'u1',
    splitType: 'equal',
    splits: [
      { userId: 'u1', amount: 50 },
      { userId: 'u2', amount: 50 },
    ],
    date: '2026-11-10',
    memberIds: ['u1', 'u2'],
    createdBy: 'u1',
    createdAt: '2026-11-10T00:00:00Z',
    ...over,
  } as Expense;
}

const EVENT: Event = {
  id: 'ev1',
  name: 'Lisbon',
  startDate: '2026-11-07',
  endDate: '2026-11-09',
  memberIds: ['u1', 'u2', 'u3'],
  kind: 'trip',
  createdBy: 'u1',
  createdAt: '2026-11-01T00:00:00Z',
} as Event;

const EXPENSES: Expense[] = [
  expense({ id: 'e1', category: 'Food', groupId: 'g1' }),
  expense({
    id: 'e2',
    amount: 60,
    category: 'Transport',
    groupId: 'g1',
    paidBy: 'u2',
    date: '2026-11-12',
    splits: [
      { userId: 'u1', amount: 20 },
      { userId: 'u2', amount: 40 },
    ],
  }),
  expense({ id: 'e3', amount: 200, category: 'Food', groupId: 'g2', date: '2026-10-20' }),
  expense({ id: 'e4', amount: 80, currency: 'EUR', date: '2026-11-05' }),
  expense({
    id: 'e5',
    amount: 90,
    category: 'Fun',
    eventId: 'ev1',
    date: '2026-11-08',
    paidBy: 'u2',
    splits: [
      { userId: 'u1', amount: 30 },
      { userId: 'u2', amount: 30 },
      { userId: 'u3', amount: 30 },
    ],
  }),
];

// EUR has no rate: the B16 pattern, never guessed.
const convert = (amount: number, currency: string): number | null =>
  currency === 'EUR' ? null : amount;

describe('periodRange', () => {
  it('resolves the four periods against the clock, inclusive, as calendar dates', () => {
    expect(periodRange('this-month', NOW)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(periodRange('last-month', NOW)).toEqual({ from: '2026-10-01', to: '2026-10-31' });
    expect(periodRange('last-3-months', NOW)).toEqual({ from: '2026-09-01', to: '2026-11-30' });
    expect(periodRange('this-year', NOW)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
  });

  it('crosses a year boundary for last month in January', () => {
    expect(periodRange('last-month', new Date(2026, 0, 5))).toEqual({
      from: '2025-12-01',
      to: '2025-12-31',
    });
  });

  it('offers the four periods in the spec order with plain labels', () => {
    expect(INSIGHTS_PERIODS.map((p) => p.label)).toEqual([
      'This month',
      'Last month',
      'Last 3 months',
      'This year',
    ]);
  });
});

describe('filterExpenses', () => {
  const range = periodRange('this-month', NOW);

  it('keeps every expense of the period for the all scope', () => {
    expect(filterExpenses(EXPENSES, { kind: 'all' }, range).map((e) => e.id)).toEqual([
      'e1',
      'e2',
      'e4',
      'e5',
    ]);
  });

  it('narrows to a group or an event', () => {
    expect(filterExpenses(EXPENSES, { kind: 'group', id: 'g1' }, range).map((e) => e.id)).toEqual([
      'e1',
      'e2',
    ]);
    expect(filterExpenses(EXPENSES, { kind: 'event', id: 'ev1' }, range).map((e) => e.id)).toEqual([
      'e5',
    ]);
  });

  it('has no period bound without a range', () => {
    expect(filterExpenses(EXPENSES, { kind: 'group', id: 'g2' }).map((e) => e.id)).toEqual(['e3']);
  });
});

describe('summarizeInsights', () => {
  const base = { expenses: EXPENSES, events: [EVENT], uid: 'u1', convert, now: NOW };

  it("headline numbers are F9a's outputs on the same fixtures (My share)", () => {
    const summary = summarizeInsights({
      ...base,
      period: 'this-month',
      scope: { kind: 'all' },
      measure: 'share',
    });
    const inPeriod = filterExpenses(EXPENSES, { kind: 'all' }, periodRange('this-month', NOW));
    const byCategory = shareByCategory(inPeriod, 'u1', convert);
    expect(summary.myShare).toBe(byCategory.total);
    expect(summary.myShare).toBe(100); // 50 + 20 + 30; the EUR one has no rate
    expect(summary.categories).toEqual(byCategory.categories);
    const paid = paidByTotals(inPeriod, convert);
    expect(summary.totalSpent).toBe(paid.payers.reduce((s, p) => s + p.total, 0));
    expect(summary.totalSpent).toBe(250);
  });

  it('lists the expenses without a rate once, from either measure, never guessing them', () => {
    const summary = summarizeInsights({
      ...base,
      period: 'this-month',
      scope: { kind: 'all' },
      measure: 'share',
    });
    expect(summary.missingRate.map((e) => e.id)).toEqual(['e4']);
  });

  it('Total spent measure groups whole amounts, and shares nothing about members', () => {
    const summary = summarizeInsights({
      ...base,
      period: 'this-month',
      scope: { kind: 'group', id: 'g1' },
      measure: 'total',
    });
    expect(summary.categories.map((c) => [c.category, c.total])).toEqual([
      ['Food', 100],
      ['Transport', 60],
    ]);
    expect(summary.paidBy).toEqual([
      { userId: 'u1', total: 100 },
      { userId: 'u2', total: 60 },
    ]);
    // The headline pair is the same in both measures.
    expect(summary.myShare).toBe(70);
    expect(summary.totalSpent).toBe(160);
  });

  it('shows Paid by only for a group or event scope AND the Total measure', () => {
    const args = { ...base, period: 'this-month' as const };
    expect(
      summarizeInsights({ ...args, scope: { kind: 'all' }, measure: 'total' }).paidBy,
    ).toBeNull();
    expect(
      summarizeInsights({ ...args, scope: { kind: 'group', id: 'g1' }, measure: 'share' }).paidBy,
    ).toBeNull();
    expect(
      summarizeInsights({ ...args, scope: { kind: 'event', id: 'ev1' }, measure: 'total' }).paidBy,
    ).not.toBeNull();
  });

  it("builds the trip view from F9a's tripDaily for an event scope only", () => {
    const summary = summarizeInsights({
      ...base,
      period: 'this-month',
      scope: { kind: 'event', id: 'ev1' },
      measure: 'share',
    });
    expect(summary.trip).toEqual(tripDaily(EXPENSES, EVENT, convert));
    expect(summary.trip?.perPersonPerDay).toBe(10);
    expect(
      summarizeInsights({
        ...base,
        period: 'this-month',
        scope: { kind: 'group', id: 'g1' },
        measure: 'share',
      }).trip,
    ).toBeNull();
  });

  it("builds the monthly trend from F9a's monthlyShare over the scope, ignoring the period", () => {
    const summary = summarizeInsights({
      ...base,
      period: 'last-month',
      scope: { kind: 'all' },
      measure: 'share',
    });
    expect(summary.months).toEqual(
      monthlyShare(EXPENSES, 'u1', convert, { months: 12, now: NOW }).months,
    );
  });

  it('exposes no per-member share or consumption aggregate', () => {
    const summary = summarizeInsights({
      ...base,
      period: 'this-month',
      scope: { kind: 'group', id: 'g1' },
      measure: 'total',
    });
    expect(Object.keys(summary).sort()).toEqual(
      [
        'categories',
        'count',
        'missingRate',
        'months',
        'myShare',
        'paidBy',
        'range',
        'totalSpent',
        'trip',
      ].sort(),
    );
  });
});

describe('totalShare', () => {
  it("is the viewer's converted share of the given expenses, with the ones that have no rate", () => {
    const result = totalShare(EXPENSES, 'u1', convert);
    expect(result.total).toBe(shareByCategory(EXPENSES, 'u1', convert).total);
    expect(result.missingRate.map((e) => e.id)).toEqual(['e4']);
  });
});

describe('ratesAsOf', () => {
  const cache = new Map([
    ['EUR', { rates: { USD: 1.1 }, timestamp: 2000 }],
    ['GBP', { rates: { USD: 1.3 }, timestamp: 1000 }],
  ]);

  it('is the OLDEST cached rate among the foreign currencies in play', () => {
    expect(ratesAsOf(cache, ['EUR', 'GBP', 'USD'], 'USD')).toBe(1000);
  });

  it('is null when no foreign currency is in play or none is cached', () => {
    expect(ratesAsOf(cache, ['USD'], 'USD')).toBeNull();
    expect(ratesAsOf(cache, ['JPY'], 'USD')).toBeNull();
  });
});
