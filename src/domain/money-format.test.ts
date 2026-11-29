import { describe, expect, it } from 'vitest';
import type { Expense } from '../schemas/expense';
import type { Settlement } from '../schemas/settlement';
import { expensesToCSV, settlementsToCSV } from './csvExport';
import { formatCurrency } from './formatters';

/**
 * B21c behaviour contract: money reads the same everywhere (grouping, the
 * currency's own decimals, an unambiguous symbol, sign before the symbol) and
 * the CSV carries what a spreadsheet needs to reproduce the balances.
 */
describe('formatCurrency', () => {
  it('groups thousands', () => {
    expect(formatCurrency(1234567.891, 'USD')).toBe('$1,234,567.89');
  });
  it('puts the sign before the symbol and never shows negative zero', () => {
    expect(formatCurrency(-5, 'USD')).toBe('-$5.00');
    expect(formatCurrency(-0.001, 'USD')).toBe('$0.00');
  });
  it('does not show dollar-sign for non-dollar currencies', () => {
    expect(formatCurrency(5, 'BRL')).toBe('R$5.00');
    expect(formatCurrency(5, 'MXN')).toBe('MX$5.00');
    expect(formatCurrency(5, 'CAD')).toBe('CA$5.00');
  });
  it('uses the currency decimals: none for JPY and KRW', () => {
    expect(formatCurrency(100, 'JPY')).toBe('¥100');
    expect(formatCurrency(1500, 'KRW')).toBe('₩1,500');
  });
  it('keeps the USD fallback for an unsupported code', () => {
    expect(formatCurrency(5, 'ZZZ')).toBe('$5.00');
  });
});

const exp = (over: Partial<Expense>): Expense => ({
  id: 'e1',
  groupId: null,
  description: 'Dinner',
  amount: 100,
  currency: 'USD',
  paidBy: 'a',
  splitType: 'percentage',
  splits: [
    { userId: 'a', amount: 70 },
    { userId: 'b', amount: 30 },
  ],
  date: '2026-11-29',
  memberIds: ['a', 'b'],
  createdBy: 'a',
  createdAt: '2026-11-29T00:00:00.000Z',
  ...over,
});
const users = [
  { id: 'a', name: 'Ana' },
  { id: 'b', name: 'Beto' },
];

describe('expensesToCSV', () => {
  it('writes the date as ISO YYYY-MM-DD, whatever the browser locale', () => {
    const row = expensesToCSV([exp({})], users, []).split('\n')[1]!;
    expect(row.startsWith('"2026-11-29"')).toBe(true);
  });
  it("has a Splits column with every person's share", () => {
    const [header, row] = expensesToCSV([exp({})], users, []).split('\n');
    expect(header).toBe(
      'Date,Description,Amount,Currency,Paid By,Participants,Splits,Event,Status,Notes',
    );
    expect(row).toContain('"Ana:70.00;Beto:30.00"');
  });
  it('writes JPY amounts and shares without decimals', () => {
    const row = expensesToCSV(
      [
        exp({
          currency: 'JPY',
          amount: 101,
          splits: [
            { userId: 'a', amount: 51 },
            { userId: 'b', amount: 50 },
          ],
        }),
      ],
      users,
      [],
    ).split('\n')[1]!;
    expect(row).toContain('"101"');
    expect(row).toContain('"Ana:51;Beto:50"');
  });
  it('neutralizes a formula-looking name inside Splits', () => {
    const row = expensesToCSV(
      [exp({})],
      [{ id: 'a', name: '=HYPERLINK("x")' }, users[1]!],
      [],
    ).split('\n')[1]!;
    expect(row).toContain('"\'=HYPERLINK');
  });
});

describe('settlementsToCSV', () => {
  const s: Settlement = {
    id: 's1',
    groupId: null,
    fromUserId: 'b',
    toUserId: 'a',
    amount: 30,
    currency: 'USD',
    date: '2026-11-30',
    method: 'cash',
    notes: '+note',
    memberIds: ['a', 'b'],
    createdBy: 'b',
    createdAt: '2026-11-30T00:00:00.000Z',
    eventId: 'ev',
  };
  it('exports from, to, amount, currency, date, event, method and notes', () => {
    const [header, row] = settlementsToCSV([s], users, [{ id: 'ev', name: 'Trip' }]).split('\n');
    expect(header).toBe('Date,From,To,Amount,Currency,Event,Method,Notes');
    expect(row).toBe('"2026-11-30","Beto","Ana","30.00","USD","Trip","cash","\'+note"');
  });
  it('is just the header for no settlements', () => {
    expect(settlementsToCSV([], users, [])).toBe('Date,From,To,Amount,Currency,Event,Method,Notes');
  });
});
