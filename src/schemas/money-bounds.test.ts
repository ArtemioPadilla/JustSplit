import { describe, expect, it } from 'vitest';
import { CreateExpenseInputSchema } from './expense';
import { ExpenseFormValuesSchema } from './expense-form';
import { RecordPaymentFormSchema } from './settlement-form';
import { SettleInputSchema } from './settlement';

/** B21c behaviour contract: amounts have an upper bound, follow the currency's decimals, and a write never carries a negative share. */
const form = {
  description: 'Dinner',
  amount: '10',
  currency: 'USD',
  date: '2026-09-28',
  category: 'food',
  paidBy: 'a',
  participantIds: ['a'],
  splitType: 'equal',
  shares: {},
} as const;

describe('expense form amount', () => {
  it('rejects an amount above numeric(14,2) with a clear message', () => {
    const r = ExpenseFormValuesSchema.safeParse({ ...form, amount: '1000000000000' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toBe('Amount is too large.');
  });
  it('accepts the largest storable amount', () => {
    expect(ExpenseFormValuesSchema.safeParse({ ...form, amount: '999999999999.99' }).success).toBe(
      true,
    );
  });
  it('rejects decimals for JPY, accepts them for USD', () => {
    const jpy = ExpenseFormValuesSchema.safeParse({ ...form, currency: 'JPY', amount: '10.5' });
    expect(jpy.success).toBe(false);
    expect(jpy.error?.issues[0]?.message).toBe('JPY has no decimals. Enter a whole amount.');
    expect(
      ExpenseFormValuesSchema.safeParse({ ...form, currency: 'JPY', amount: '10' }).success,
    ).toBe(true);
    expect(ExpenseFormValuesSchema.safeParse({ ...form, amount: '10.5' }).success).toBe(true);
  });
});

describe('payment form amount', () => {
  const pay = { amount: '10', currency: 'USD', date: '2026-09-28' };
  it('rejects an amount that is too large', () => {
    const r = RecordPaymentFormSchema.safeParse({ ...pay, amount: '1000000000000' });
    expect(r.error?.issues[0]?.message).toBe('The amount is too large.');
  });
  it('rejects decimals for KRW', () => {
    expect(
      RecordPaymentFormSchema.safeParse({ ...pay, currency: 'KRW', amount: '0.5' }).success,
    ).toBe(false);
    expect(
      RecordPaymentFormSchema.safeParse({ ...pay, currency: 'KRW', amount: '5' }).success,
    ).toBe(true);
  });
});

describe('repo-level input schemas', () => {
  it('SettleInputSchema rejects an amount above the column limit', () => {
    expect(
      SettleInputSchema.safeParse({
        fromUserId: 'a',
        toUserId: 'b',
        amount: 1e12,
        currency: 'USD',
        date: '2026-09-28',
      }).success,
    ).toBe(false);
  });
  const create = {
    groupId: null,
    description: 'x',
    amount: 100,
    currency: 'USD',
    paidBy: 'a',
    splitType: 'exact',
    splits: [
      { userId: 'a', amount: 150 },
      { userId: 'b', amount: -50 },
    ],
    date: '2026-09-28',
    memberIds: ['a', 'b'],
    createdBy: 'a',
  };
  it('CreateExpenseInputSchema rejects a negative split and an oversize amount', () => {
    expect(CreateExpenseInputSchema.safeParse(create).success).toBe(false);
    expect(
      CreateExpenseInputSchema.safeParse({
        ...create,
        splits: [{ userId: 'a', amount: 100 }],
        amount: 1e12,
      }).success,
    ).toBe(false);
    expect(
      CreateExpenseInputSchema.safeParse({
        ...create,
        splits: [
          { userId: 'a', amount: 60 },
          { userId: 'b', amount: 40 },
        ],
      }).success,
    ).toBe(true);
  });
});
