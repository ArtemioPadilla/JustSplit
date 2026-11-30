import { describe, expect, it } from 'vitest';
import {
  STALE_AFTER_MS,
  amountWithCode,
  expenseSummaryLines,
  isStaleData,
  pairAmount,
  personalNetBalances,
} from './share-scope';

describe('share-scope helpers (F1b)', () => {
  it('turns the pairwise rows into a zero-sum net balance per person (positive = is owed)', () => {
    const net = personalNetBalances(
      [
        { userId: 'u2', name: 'Beto', balance: 30 },
        { userId: 'u3', name: 'Caro', balance: -12.5 },
      ],
      'u1',
    );
    expect(net).toEqual({ u1: 17.5, u2: -30, u3: 12.5 });
  });

  it('states an amount in the currency of its debt when it has one (ADR 0021), else the display currency', () => {
    expect(amountWithCode(112.5, 'EUR')).toBe('112.50 EUR');
    expect(amountWithCode(124000, 'JPY')).toBe('124000 JPY');
    expect(pairAmount({ fromUser: 'a', toUser: 'b', amount: 13.4 }, 'USD')).toEqual({
      amount: 13.4,
      currency: 'USD',
    });
    expect(
      pairAmount(
        { fromUser: 'a', toUser: 'b', amount: 13.4, native: { amount: 2000, currency: 'JPY' } },
        'USD',
      ),
    ).toEqual({ amount: 2000, currency: 'JPY' });
  });

  it('maps expenses to breakdown lines with the payer id', () => {
    const lines = expenseSummaryLines([
      { description: 'Dinner', amount: 90, currency: 'EUR', paidBy: 'u1', id: 'x' },
    ]);
    expect(lines).toEqual([{ description: 'Dinner', amount: 90, currency: 'EUR', paidBy: 'u1' }]);
  });

  it('calls data stale once it is older than the threshold, or has never loaded', () => {
    const now = 1_000_000_000;
    expect(isStaleData(now - 1000, now)).toBe(false);
    expect(isStaleData(now - STALE_AFTER_MS - 1, now)).toBe(true);
    expect(isStaleData(0, now)).toBe(true);
  });
});
