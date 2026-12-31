import { describe, expect, it } from 'vitest';
import { ExpenseFormValuesSchema } from './expense-form';

/**
 * B21a: the database now bounds expenses.description (1..200) and notes (<= 2000)
 * (migration 018). The form says so in plain words before the write, instead of
 * surfacing a constraint error.
 */
const valid = {
  description: 'Dinner',
  amount: '12.50',
  currency: 'USD',
  date: '2026-09-28',
  category: 'food',
  paidBy: 'u1',
  participantIds: ['u1', 'u2'],
  splitType: 'equal',
  shares: {},
} as const;

const messages = (over: Record<string, unknown>) => {
  const result = ExpenseFormValuesSchema.safeParse({ ...valid, ...over });
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
};

describe('ExpenseFormValuesSchema length bounds', () => {
  it('accepts a 200-character description and 2000-character notes', () => {
    expect(messages({ description: 'x'.repeat(200), notes: 'y'.repeat(2000) })).toEqual([]);
  });

  it('rejects a description over 200 characters with a plain sentence', () => {
    expect(messages({ description: 'x'.repeat(201) })).toEqual([
      'Keep the description to 200 characters or fewer.',
    ]);
  });

  it('rejects notes over 2000 characters with a plain sentence', () => {
    expect(messages({ notes: 'y'.repeat(2001) })).toEqual([
      'Keep the notes to 2000 characters or fewer.',
    ]);
  });
});
