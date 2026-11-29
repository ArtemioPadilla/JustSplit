import { describe, expect, it } from 'vitest';
import { diffExpensePatch } from './expenseDiff';

/**
 * Plan B21f. Behaviour contract: an edit sends only what the person changed, so a
 * concurrent edit of another field is not overwritten with this form's stale copy.
 */
const base = {
  description: 'Tacos',
  amount: 100,
  currency: 'USD',
  paidBy: 'u1',
  splitType: 'equal' as const,
  splits: [
    { userId: 'u1', amount: 50 },
    { userId: 'u2', amount: 50 },
  ],
  date: '2026-05-01',
  category: 'food',
  notes: 'x',
  memberIds: ['u1', 'u2'],
};

describe('diffExpensePatch', () => {
  it('is empty when nothing changed', () => {
    expect(
      diffExpensePatch(base, {
        ...base,
        splits: base.splits.map((s) => ({ ...s })),
        memberIds: [...base.memberIds],
      }),
    ).toEqual({});
  });

  it('contains only the changed fields', () => {
    expect(diffExpensePatch(base, { ...base, description: 'Tacos al pastor' })).toEqual({
      description: 'Tacos al pastor',
    });
  });

  it('includes splits when they change and compares them by value', () => {
    const next = {
      ...base,
      amount: 200,
      splits: [
        { userId: 'u1', amount: 100 },
        { userId: 'u2', amount: 100 },
      ],
    };
    expect(diffExpensePatch(base, next)).toEqual({ amount: 200, splits: next.splits });
  });

  it('treats an absent split percentage and an undefined one as the same', () => {
    const next = {
      ...base,
      splits: [
        { userId: 'u1', amount: 50, percentage: undefined },
        { userId: 'u2', amount: 50 },
      ],
    };
    expect(diffExpensePatch(base, next)).toEqual({});
  });

  it('treats empty and absent notes as the same, and clearing notes as a change', () => {
    expect(diffExpensePatch({ ...base, notes: '' }, { ...base, notes: undefined })).toEqual({});
    expect(diffExpensePatch({ ...base, notes: undefined }, { ...base, notes: '' })).toEqual({});
    expect(diffExpensePatch(base, { ...base, notes: undefined })).toEqual({ notes: undefined });
  });

  it('includes memberIds when the set changed', () => {
    expect(diffExpensePatch(base, { ...base, memberIds: ['u1', 'u2', 'u3'] })).toEqual({
      memberIds: ['u1', 'u2', 'u3'],
    });
  });
});
