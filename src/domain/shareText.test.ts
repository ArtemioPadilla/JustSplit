import { describe, expect, it } from 'vitest';
import {
  buildOwedNote,
  buildReminder,
  buildScopeSummary,
  type ScopeSummaryInput,
} from './shareText';

const asOf = '2026-11-29T14:05:00Z';
const base = { asOf, locale: 'en-GB', timeZone: 'UTC' } as const;
const names = { a: 'Ana', b: 'Beto', c: 'Carla', d: 'Dani' };

const trip: ScopeSummaryInput = {
  ...base,
  title: 'Lisbon trip',
  total: 1240,
  expenseCount: 18,
  currency: 'EUR',
  suggestions: [
    { fromUser: 'b', toUser: 'a', amount: 112.5 },
    { fromUser: 'c', toUser: 'a', amount: 47.25 },
    { fromUser: 'c', toUser: 'd', amount: 20 },
  ],
  balances: { a: 159.75, d: 20, b: -112.5, c: -67.25 },
  names,
};

const lines = (text: string) => text.split('\n');

describe('buildScopeSummary', () => {
  it('renders the 4-person trip template', () => {
    expect(buildScopeSummary(trip)).toBe(
      [
        'Lisbon trip, settling up (as of 29 Nov 2026)',
        'Total spent: 1,240.00 EUR across 18 expenses',
        '',
        'Suggested payments:',
        '• Beto → Ana: 112.50 EUR',
        '• Carla → Ana: 47.25 EUR',
        '• Carla → Dani: 20.00 EUR',
        '',
        'Balances: Ana +159.75 · Dani +20.00 · Beto −112.50 · Carla −67.25',
        "Amounts converted to EUR at the day's rates; settled payments already subtracted.",
        'Shared from JustSplit',
      ].join('\n'),
    );
  });

  it('renders a 3-person fixture and singular expense count', () => {
    const text = buildScopeSummary({
      ...base,
      title: 'Flat',
      total: 30,
      expenseCount: 1,
      currency: 'USD',
      suggestions: [
        { fromUser: 'b', toUser: 'a', amount: 10 },
        { fromUser: 'c', toUser: 'a', amount: 10 },
      ],
      balances: { a: 20, b: -10, c: -10 },
      names,
    });
    expect(text).toContain('Total spent: 30.00 USD across 1 expense\n');
    expect(text).toContain('Balances: Ana +20.00 · Beto −10.00 · Carla −10.00');
  });

  it('formats per the locale parameter, not the environment', () => {
    const de = buildScopeSummary({ ...trip, locale: 'de-DE' });
    expect(de).toContain('Total spent: 1.240,00 EUR');
    const us = buildScopeSummary({ ...trip, locale: 'en-US' });
    expect(us).toContain('(as of Nov 29, 2026)');
  });

  it('shows a multi-currency scope in the display currency only', () => {
    const text = buildScopeSummary({ ...trip, currency: 'MXN', total: 25000.5 });
    expect(text).toContain('Total spent: 25,000.50 MXN');
    expect(text).toContain('Amounts converted to MXN');
    expect(text).not.toContain('EUR');
  });

  it('handles partially settled balances (settled people are omitted)', () => {
    const text = buildScopeSummary({
      ...trip,
      suggestions: [{ fromUser: 'b', toUser: 'a', amount: 12.5 }],
      balances: { a: 12.5, b: -12.5, c: 0, d: 0.004 },
    });
    expect(text).toContain('• Beto → Ana: 12.50 EUR');
    expect(text).toContain('Balances: Ana +12.50 · Beto −12.50\n');
    expect(text).not.toContain('Everyone is settled up.');
  });

  it('says everyone is settled up when nothing is owed', () => {
    const text = buildScopeSummary({
      ...trip,
      suggestions: [],
      balances: { a: 0, b: 0.001, c: 0, d: 0 },
    });
    expect(text).toContain('Everyone is settled up.');
    expect(text).not.toContain('Suggested payments:');
    expect(text).not.toContain('Balances:');
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(text.endsWith('Shared from JustSplit')).toBe(true);
  });

  it('names an unknown uid "Someone"', () => {
    const text = buildScopeSummary({ ...trip, names: { a: 'Ana' } });
    expect(text).toContain('• Someone → Ana: 112.50 EUR');
    expect(text).toContain('Someone −112.50');
  });

  it('caps the expense breakdown at 20 lines with an "…and N more" line', () => {
    const includeExpenses = Array.from({ length: 27 }, (_, i) => ({
      description: `Item ${i + 1}`,
      amount: 10 + i,
      currency: i === 0 ? 'USD' : 'EUR',
      paidBy: i % 2 ? 'a' : 'zzz',
    }));
    const text = buildScopeSummary({ ...trip, includeExpenses });
    const bullets = lines(text).filter((l) => l.startsWith('• Item'));
    expect(bullets).toHaveLength(20);
    expect(bullets[0]).toBe('• Item 1: 10.00 USD, paid by Someone');
    expect(bullets[1]).toBe('• Item 2: 11.00 EUR, paid by Ana');
    expect(text).toContain('…and 7 more');
    expect(text).not.toContain('Item 21');
  });

  it('has no "more" line at exactly 20 expenses, and no section when empty', () => {
    const mk = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        description: `E${i}`,
        amount: 1,
        currency: 'EUR',
        paidBy: 'a',
      }));
    expect(buildScopeSummary({ ...trip, includeExpenses: mk(20) })).not.toContain('more');
    expect(buildScopeSummary({ ...trip, includeExpenses: [] })).not.toContain('Expenses:');
  });

  it('adds the partial-visibility line only when partial', () => {
    expect(buildScopeSummary(trip)).not.toContain('Based on the expenses shared with me.');
    expect(buildScopeSummary({ ...trip, partial: true })).toContain(
      'Based on the expenses shared with me.',
    );
  });

  it('writes "as of <time>" for a stale cache instead of the date', () => {
    const text = buildScopeSummary({ ...trip, stale: true });
    expect(lines(text)[0]).toBe('Lisbon trip, settling up (as of 14:05)');
    expect(text).not.toContain('29 Nov 2026');
  });

  it('accepts a Date as asOf', () => {
    expect(buildScopeSummary({ ...trip, asOf: new Date(asOf) })).toContain('(as of 29 Nov 2026)');
  });
});

const pair = {
  debtorName: 'Beto',
  creditorName: 'Ana',
  amount: 112.5,
  currency: 'EUR',
  scopeTitle: 'Lisbon trip',
  asOf,
  locale: 'en-GB',
  timeZone: 'UTC',
};

describe('buildReminder', () => {
  it('friendly tone', () => {
    expect(buildReminder({ ...pair, tone: 'friendly' })).toBe(
      "Hi Beto! Quick note from JustSplit: for the Lisbon trip, your share comes to 112.50 EUR to me (Ana). No rush. Whenever suits you. If something looks off, tell me and I'll check.",
    );
  });

  it('neutral tone', () => {
    expect(buildReminder({ ...pair, tone: 'neutral' })).toBe(
      'Lisbon trip: 112.50 EUR from Beto to Ana (as of 29 Nov 2026), per JustSplit.',
    );
  });
});

describe('buildOwedNote', () => {
  it('writes the debtor-to-creditor note', () => {
    expect(buildOwedNote(pair)).toBe(
      'Lisbon trip: I owe you 112.50 EUR (as of 29 Nov 2026). Sending it soon.',
    );
  });

  it('can drop the removable last sentence', () => {
    expect(buildOwedNote({ ...pair, includeClosing: false })).toBe(
      'Lisbon trip: I owe you 112.50 EUR (as of 29 Nov 2026).',
    );
  });
});

describe('no URLs in any output', () => {
  const url = /https?:|www\.|\/\S|:\/\//i;
  const outputs = [
    buildScopeSummary(trip),
    buildScopeSummary({ ...trip, partial: true, stale: true }),
    buildScopeSummary({ ...trip, suggestions: [], balances: {} }),
    buildScopeSummary({
      ...trip,
      includeExpenses: [{ description: 'Taxi', amount: 5, currency: 'EUR', paidBy: 'a' }],
    }),
    buildReminder({ ...pair, tone: 'friendly' }),
    buildReminder({ ...pair, tone: 'neutral' }),
    buildOwedNote(pair),
  ];
  it.each(outputs.map((o, i) => [i, o] as const))('output %i has no URL', (_i, out) => {
    expect(out).not.toMatch(url);
  });
});

describe('B21 money rules (ADR 0020 currency units, ADR 0021 settle in the debt currency)', () => {
  it('writes a zero-decimal currency in whole units (JPY/KRW have no minor unit)', () => {
    const text = buildScopeSummary({
      ...base,
      title: 'Tokyo trip',
      total: 124000,
      expenseCount: 4,
      currency: 'JPY',
      suggestions: [{ fromUser: 'b', toUser: 'a', amount: 11250 }],
      balances: { a: 11250, b: -11250 },
      names,
      includeExpenses: [{ description: 'Ramen', amount: 3200, currency: 'JPY', paidBy: 'a' }],
    });
    expect(text).toContain('Total spent: 124,000 JPY across 4 expenses');
    expect(text).toContain('• Beto → Ana: 11,250 JPY');
    expect(text).toContain('Balances: Ana +11,250 · Beto −11,250');
    expect(text).toContain('• Ramen: 3,200 JPY, paid by Ana');
    expect(text).not.toContain('.00');
  });

  it('writes a reminder and an owed note in whole yen', () => {
    const yen = { ...pair, amount: 2000, currency: 'JPY' };
    expect(buildReminder({ ...yen, tone: 'neutral' })).toBe(
      'Lisbon trip: 2,000 JPY from Beto to Ana (as of 29 Nov 2026), per JustSplit.',
    );
    expect(buildOwedNote(yen)).toBe(
      'Lisbon trip: I owe you 2,000 JPY (as of 29 Nov 2026). Sending it soon.',
    );
  });

  it('states a suggestion with a native debt in that currency, which is what the payment records', () => {
    const text = buildScopeSummary({
      ...trip,
      currency: 'USD',
      total: 26.8,
      suggestions: [
        { fromUser: 'b', toUser: 'a', amount: 13.4, native: { amount: 2000, currency: 'JPY' } },
      ],
      balances: { a: 13.4, b: -13.4 },
    });
    expect(text).toContain('• Beto → Ana: 2,000 JPY (about 13.40 USD)');
    expect(text).toContain('Balances: Ana +13.40 · Beto −13.40');
  });
});
