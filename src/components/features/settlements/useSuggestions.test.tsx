// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { materializeSplits } from '@/domain/expenseCalculator';
import type { Expense } from '@/schemas/expense';
import type { Settlement } from '@/schemas/settlement';
import { useSuggestions } from './useSuggestions';

/**
 * Plan B21d: an event whose money is all in one currency is settled in THAT currency, so the suggested payment
 * (and the one recorded) is exact whatever the exchange rate does later. A mixed event is settled in the display currency.
 */
const PEOPLE = ['a', 'b'];
function expense(id: string, amount: number, currency: string): Expense {
  return {
    id,
    groupId: null,
    description: id,
    amount,
    currency,
    paidBy: 'a',
    splitType: 'equal',
    splits: materializeSplits(amount, { splitType: 'equal', participantIds: PEOPLE, payerId: 'a' }),
    date: '2026-09-28',
    eventId: 'ev',
    memberIds: PEOPLE,
    createdBy: 'a',
    createdAt: '2026-09-28T00:00:00.000Z',
    settledAt: null,
  };
}
const toUsd = (amount: number, currency: string) => (currency === 'MXN' ? amount * 0.06 : amount);
const none: Settlement[] = [];

describe('useSuggestions debt currency', () => {
  it('an all-MXN event viewed in USD suggests the MXN amount, with its USD equivalent', async () => {
    const expenses = [expense('e1', 200, 'MXN')];
    const { result } = renderHook(() =>
      useSuggestions({
        expenses,
        settlements: none,
        displayCurrency: 'USD',
        convert: toUsd,
        ready: true,
        eventId: 'ev',
      }),
    );
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current).toEqual({
      status: 'ready',
      suggestions: [
        { fromUser: 'b', toUser: 'a', amount: 6, native: { amount: 100, currency: 'MXN' } },
      ],
    });
  });

  it('a mixed event suggests in the display currency, with no native amount', async () => {
    const expenses = [expense('e1', 200, 'MXN'), expense('e2', 20, 'USD')];
    const { result } = renderHook(() =>
      useSuggestions({
        expenses,
        settlements: none,
        displayCurrency: 'USD',
        convert: toUsd,
        ready: true,
        eventId: 'ev',
      }),
    );
    await waitFor(() => expect(result.current.status).toBe('ready'));
    const suggestions = result.current.status === 'ready' ? result.current.suggestions : [];
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).not.toHaveProperty('native');
  });
});
