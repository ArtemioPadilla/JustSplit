import { describe, expect, it } from 'vitest';
import type { Expense } from '@/schemas/expense';
import type { Event } from '@/schemas/event';
import * as insights from './insights';
import { myShare, monthlyShare, paidByTotals, shareByCategory, tripDaily } from './insights';

const NOW = new Date(2026, 2, 15); // 15 Mar 2026, local

function expense(over: Partial<Expense> & { id: string }): Expense {
  return {
    groupId: null,
    description: 'x',
    amount: 100,
    currency: 'EUR',
    paidBy: 'me',
    splitType: 'equal',
    splits: [
      { userId: 'me', amount: 50 },
      { userId: 'ana', amount: 50 },
    ],
    date: '2026-03-10',
    memberIds: ['me', 'ana'],
    createdBy: 'me',
    createdAt: '2026-03-10T00:00:00Z',
    ...over,
  } as Expense;
}

// EUR is the display currency; USD converts at 0.5; GBP has no rate.
const convert = (amount: number, currency: string): number | null => {
  if (currency === 'EUR') return amount;
  if (currency === 'USD') return amount * 0.5;
  return null;
};

describe('myShare', () => {
  it("returns the viewer's split amount", () => {
    expect(myShare(expense({ id: 'a' }), 'me')).toBe(50);
  });
  it('returns 0 when the viewer is not in the splits', () => {
    expect(myShare(expense({ id: 'a' }), 'zed')).toBe(0);
  });
  it('sums duplicate split rows for the viewer', () => {
    const e = expense({
      id: 'a',
      splits: [
        { userId: 'me', amount: 10 },
        { userId: 'me', amount: 5 },
      ],
    });
    expect(myShare(e, 'me')).toBe(15);
  });
});

describe('shareByCategory', () => {
  it('groups the share (not the whole amount) by category, converting currencies', () => {
    const result = shareByCategory(
      [
        expense({ id: 'a', category: 'food' }),
        expense({
          id: 'b',
          category: 'food',
          currency: 'USD',
          splits: [{ userId: 'me', amount: 40 }],
        }),
        expense({ id: 'c', category: 'travel', splits: [{ userId: 'me', amount: 30 }] }),
        expense({ id: 'd', category: undefined, splits: [{ userId: 'me', amount: 5 }] }),
      ],
      'me',
      convert,
    );
    expect(result.categories.map((c) => [c.category, c.total])).toEqual([
      ['food', 70],
      ['travel', 30],
      ['Uncategorized', 5],
    ]);
    expect(result.total).toBe(105);
    expect(result.categories[0]!.percentage).toBeCloseTo(66.67, 2);
    expect(result.missingRate).toEqual([]);
  });

  it('lists an expense with no rate in missingRate and never guesses a value', () => {
    const gbp = expense({ id: 'g', currency: 'GBP', category: 'food' });
    const result = shareByCategory([expense({ id: 'a', category: 'food' }), gbp], 'me', convert);
    expect(result.total).toBe(50);
    expect(result.missingRate).toEqual([gbp]);
  });

  it('treats a throwing or non-finite convert as missing', () => {
    const e = expense({ id: 'a' });
    const boom = () => {
      throw new Error('no rate');
    };
    expect(shareByCategory([e], 'me', boom).missingRate).toEqual([e]);
    expect(shareByCategory([e], 'me', () => NaN).missingRate).toEqual([e]);
    expect(shareByCategory([e], 'me', () => undefined).total).toBe(0);
  });

  it('skips expenses where the viewer has no share, even without a rate', () => {
    const e = expense({ id: 'a', currency: 'GBP' });
    const result = shareByCategory([e], 'zed', convert);
    expect(result.categories).toEqual([]);
    expect(result.missingRate).toEqual([]);
  });
});

describe('monthlyShare', () => {
  it('returns the last N months oldest first including empty months', () => {
    const result = monthlyShare([expense({ id: 'a' })], 'me', convert, { months: 3, now: NOW });
    expect(result.months.map((m) => [m.monthKey, m.total, m.count])).toEqual([
      ['2026-01', 0, 0],
      ['2026-02', 0, 0],
      ['2026-03', 50, 1],
    ]);
  });

  it('caps months at 12 and defaults to 12', () => {
    expect(monthlyShare([], 'me', convert, { months: 40, now: NOW }).months).toHaveLength(12);
    expect(monthlyShare([], 'me', convert, { now: NOW }).months).toHaveLength(12);
  });

  it('buckets local calendar dates on the month boundary', () => {
    const result = monthlyShare(
      [expense({ id: 'last', date: '2026-02-28' }), expense({ id: 'first', date: '2026-03-01' })],
      'me',
      convert,
      { months: 2, now: NOW },
    );
    expect(result.months.map((m) => [m.monthKey, m.total])).toEqual([
      ['2026-02', 50],
      ['2026-03', 50],
    ]);
  });

  it('converts multi-currency and reports missing rates', () => {
    const gbp = expense({ id: 'g', currency: 'GBP' });
    const result = monthlyShare(
      [expense({ id: 'u', currency: 'USD', splits: [{ userId: 'me', amount: 80 }] }), gbp],
      'me',
      convert,
      { months: 1, now: NOW },
    );
    expect(result.months[0]!.total).toBe(40);
    expect(result.missingRate).toEqual([gbp]);
  });

  it('ignores expenses outside the window and where the viewer has no share', () => {
    const result = monthlyShare(
      [expense({ id: 'old', date: '2024-01-01' }), expense({ id: 'other' })],
      'zed',
      convert,
      { months: 2, now: NOW },
    );
    expect(result.months.every((m) => m.total === 0 && m.count === 0)).toBe(true);
  });
});

describe('tripDaily', () => {
  const event = {
    id: 'ev1',
    name: 'Trip',
    startDate: '2026-03-01',
    endDate: '2026-03-04',
    memberIds: ['me', 'ana'],
    kind: 'trip',
    createdBy: 'me',
    createdAt: '2026-01-01T00:00:00Z',
  } as Event;

  it('lists every day in the range, with totals and cost per person', () => {
    const result = tripDaily(
      [
        expense({ id: 'a', eventId: 'ev1', date: '2026-03-01', amount: 100 }),
        expense({ id: 'b', eventId: 'ev1', date: '2026-03-01', amount: 20, currency: 'USD' }),
        expense({ id: 'c', eventId: 'ev1', date: '2026-03-03', amount: 60 }),
      ],
      event,
      convert,
    );
    expect(result.days.map((d) => [d.date, d.total, d.perPerson, d.count])).toEqual([
      ['2026-03-01', 110, 55, 2],
      ['2026-03-02', 0, 0, 0],
      ['2026-03-03', 60, 30, 1],
      ['2026-03-04', 0, 0, 0],
    ]);
    expect(result.total).toBe(170);
    expect(result.perPerson).toBe(85);
    expect(result.perPersonPerDay).toBe(21.25);
  });

  it('puts expenses outside the range in outsideRange, not in a day', () => {
    const late = expense({ id: 'late', eventId: 'ev1', date: '2026-03-09' });
    const result = tripDaily([late], event, convert);
    expect(result.total).toBe(0);
    expect(result.outsideRange).toEqual([late]);
  });

  it('lists missing rates and ignores other events', () => {
    const gbp = expense({ id: 'g', eventId: 'ev1', currency: 'GBP', date: '2026-03-02' });
    const other = expense({ id: 'o', eventId: 'ev2', date: '2026-03-02' });
    const result = tripDaily([gbp, other], event, convert);
    expect(result.missingRate).toEqual([gbp]);
    expect(result.total).toBe(0);
  });

  it('returns no days when the event has no dates', () => {
    const undated = {
      ...event,
      startDate: undefined,
      endDate: undefined,
      date: undefined,
    } as Event;
    expect(tripDaily([], undated, convert).days).toEqual([]);
  });

  it('uses the single start date when there is no end date', () => {
    const oneDay = { ...event, endDate: undefined } as Event;
    expect(tripDaily([], oneDay, convert).days.map((d) => d.date)).toEqual(['2026-03-01']);
  });

  it('walks the range by local calendar day across a month end', () => {
    const span = { ...event, startDate: '2026-02-27', endDate: '2026-03-02' } as Event;
    expect(tripDaily([], span, convert).days.map((d) => d.date)).toEqual([
      '2026-02-27',
      '2026-02-28',
      '2026-03-01',
      '2026-03-02',
    ]);
  });
});

describe('paidByTotals', () => {
  it('totals what each person paid, converted, sorted descending', () => {
    const gbp = expense({ id: 'g', currency: 'GBP' });
    const result = paidByTotals(
      [
        expense({ id: 'a', paidBy: 'me', amount: 100 }),
        expense({ id: 'b', paidBy: 'ana', amount: 300 }),
        expense({ id: 'c', paidBy: 'me', amount: 40, currency: 'USD' }),
        gbp,
      ],
      convert,
    );
    expect(result.payers).toEqual([
      { userId: 'ana', total: 300 },
      { userId: 'me', total: 120 },
    ]);
    expect(result.missingRate).toEqual([gbp]);
  });
});

describe('module surface', () => {
  it('never exports a per-member consumption or share ranking', () => {
    const banned = /rank|leaderboard|consum|perMember|byMember|topSpender|biggestSpender|compare/i;
    expect(Object.keys(insights).filter((name) => banned.test(name))).toEqual([]);
  });
});

describe('fromDisplayConversion (B21d, ADR 0021: no silent 1:1)', () => {
  // useDisplayConversion's convert hands back the RAW amount for a currency with no rate and lists it in
  // `unavailable`; summing that raw amount would be the fabricated 1:1 rate ADR 0021 removed.
  const conversion = {
    convert: (amount: number, currency: string) => (currency === 'USD' ? amount * 0.5 : amount),
    unavailable: ['GBP'],
  };

  it('turns an unavailable currency into "no rate", so it lands in missingRate', () => {
    const gbp = expense({ id: 'g', currency: 'GBP', category: 'food' });
    const usd = expense({
      id: 'u',
      currency: 'USD',
      category: 'food',
      splits: [{ userId: 'me', amount: 40 }],
    });
    const result = shareByCategory([gbp, usd], 'me', insights.fromDisplayConversion(conversion));
    expect(result.missingRate).toEqual([gbp]);
    expect(result.total).toBe(20);
  });

  it('matches the currency case-insensitively and passes converted amounts through', () => {
    const convert = insights.fromDisplayConversion({
      convert: conversion.convert,
      unavailable: ['gbp'],
    });
    expect(convert(10, 'GBP')).toBeNull();
    expect(convert(10, 'USD')).toBe(5);
    expect(convert(10, 'EUR')).toBe(10);
  });
});
