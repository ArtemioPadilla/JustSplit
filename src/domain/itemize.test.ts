import { describe, expect, it } from 'vitest';
import type { Item, ItemExtra } from '@/schemas/items';
import {
  ItemizeDuplicateUserError,
  ItemizeSplitSumError,
  explainShare,
  itemsToSplits,
  reconcile,
  splitDifferenceEqually,
} from './itemize';

const item = (id: string, amount: number, userIds: string[], extra: Partial<Item> = {}): Item => ({
  id,
  name: id,
  amount,
  userIds,
  ...extra,
});
const service10: ItemExtra = {
  kind: 'service',
  mode: 'percent',
  value: 10,
  distribution: 'proportional',
};
const sum = (splits: { amount: number }[]) =>
  Math.round(splits.reduce((s, x) => s + x.amount * 100, 0));
const byUser = (splits: { userId: string; amount: number }[]) =>
  Object.fromEntries(splits.map((s) => [s.userId, s.amount]));

const dinner = [
  item('margherita', 12, ['A', 'B', 'C', 'D']),
  item('wine', 28, ['A', 'B']),
  item('tiramisu', 7.5, ['C']),
];

describe('itemsToSplits: the dinner fixture', () => {
  it('shares 10% service in proportion to each person items and sums to 52.25', () => {
    const r = itemsToSplits(dinner, [service10], 52.25, 'A');
    expect(r.splitType).toBe('exact');
    expect(byUser(r.splits)).toEqual({ A: 18.7, B: 18.7, C: 11.55, D: 3.3 });
    expect(sum(r.splits)).toBe(5225);
  });
  it('reconciles to the receipt total', () => {
    expect(reconcile(dinner, [service10], 52.25)).toEqual({
      itemsTotal: 47.5,
      extrasTotal: 4.75,
      total: 52.25,
      difference: 0,
    });
  });
});

describe('itemsToSplits: extras', () => {
  it('distributes an equal extra evenly regardless of items', () => {
    const tip: ItemExtra = { kind: 'tip', mode: 'amount', value: 4, distribution: 'equal' };
    const r = itemsToSplits([item('a', 10, ['A']), item('b', 30, ['B'])], [tip], 44, 'A');
    expect(byUser(r.splits)).toEqual({ A: 12, B: 32 });
  });
  it('treats a discount as negative', () => {
    const disc: ItemExtra = {
      kind: 'discount',
      mode: 'percent',
      value: 10,
      distribution: 'proportional',
    };
    const r = itemsToSplits([item('a', 10, ['A']), item('b', 30, ['B'])], [disc], 36, 'A');
    expect(byUser(r.splits)).toEqual({ A: 9, B: 27 });
    expect(reconcile([item('a', 10, ['A'])], [disc], 9).extrasTotal).toBe(-1);
  });
});

describe('itemsToSplits: quantity shares', () => {
  it('splits a line by per-user unit counts', () => {
    const r = itemsToSplits(
      [item('pizza', 30, ['A', 'B'], { quantity: 3, shares: { A: 2, B: 1 } })],
      [],
      30,
      'A',
    );
    expect(byUser(r.splits)).toEqual({ A: 20, B: 10 });
  });
});

describe('itemsToSplits: rounding remainder', () => {
  const third = [item('x', 10, ['A', 'B', 'C'])];
  it('puts the odd cent on the payer when the payer is a participant', () => {
    expect(byUser(itemsToSplits(third, [], 10, 'B').splits)).toEqual({ A: 3.33, B: 3.34, C: 3.33 });
    expect(byUser(itemsToSplits(third, [], 10, 'C').splits)).toEqual({ A: 3.33, B: 3.33, C: 3.34 });
  });
  it('puts it on the largest share when the payer is outside the splits', () => {
    const items = [item('x', 10, ['A', 'B', 'C']), item('y', 5, ['C'])];
    const r = itemsToSplits(items, [], 15, 'Z');
    expect(byUser(r.splits)).toEqual({ A: 3.33, B: 3.33, C: 8.34 });
    expect(sum(r.splits)).toBe(1500);
  });
  it('always sums exactly across awkward fractions', () => {
    const items = [item('x', 10, ['A', 'B', 'C']), item('y', 0.01, ['A', 'B'])];
    const tax: ItemExtra = {
      kind: 'tax',
      mode: 'percent',
      value: 7.5,
      distribution: 'proportional',
    };
    const rec = reconcile(items, [tax], 0);
    const r = itemsToSplits(items, [tax], rec.total, 'D');
    expect(sum(r.splits)).toBe(Math.round(rec.total * 100));
  });
});

describe('mismatch handling', () => {
  it('throws when items plus extras differ from the amount', () => {
    expect(() => itemsToSplits(dinner, [service10], 50, 'A')).toThrow(/52\.25/);
  });
  it('reports the gap and resolves it by splitting the difference equally', () => {
    const rec = reconcile(dinner, [service10], 54.25);
    expect(rec.difference).toBe(2);
    const fixed = splitDifferenceEqually(dinner, [service10], 54.25);
    expect(reconcile(dinner, fixed, 54.25).difference).toBe(0);
    const r = itemsToSplits(dinner, fixed, 54.25, 'A');
    expect(byUser(r.splits)).toEqual({ A: 19.2, B: 19.2, C: 12.05, D: 3.8 });
  });
  it('resolves a surplus with an equal discount and leaves a match alone', () => {
    const fixed = splitDifferenceEqually(dinner, [service10], 50.25);
    expect(fixed.at(-1)).toMatchObject({
      kind: 'discount',
      mode: 'amount',
      value: 2,
      distribution: 'equal',
    });
    expect(splitDifferenceEqually(dinner, [service10], 52.25)).toEqual([service10]);
  });
});

describe('explainShare', () => {
  it('lists the lines and extras that make up a person share', () => {
    const e = explainShare(dinner, [service10], 'C', 'A');
    expect(e.lines).toEqual([
      { itemId: 'margherita', name: 'margherita', amount: 3 },
      { itemId: 'tiramisu', name: 'tiramisu', amount: 7.5 },
    ]);
    expect(e.itemsSubtotal).toBe(10.5);
    expect(e.extras).toEqual([{ kind: 'service', amount: 1.05 }]);
    expect(e.total).toBe(11.55);
  });
  it('returns an empty explanation for someone with no items', () => {
    expect(explainShare(dinner, [service10], 'Q').total).toBe(0);
  });
});

describe('B21 money rules (ADR 0018 no negative split, ADR 0020 currency units)', () => {
  it('refuses a split where an equal discount would give someone a negative share', () => {
    const items = [item('water', 1, ['A']), item('steak', 19, ['B'])];
    const disc: ItemExtra = { kind: 'discount', mode: 'amount', value: 4, distribution: 'equal' };
    expect(reconcile(items, [disc], 16).difference).toBe(0);
    expect(() => itemsToSplits(items, [disc], 16, 'B')).toThrow(/negative/i);
  });

  it('allocates whole yen for JPY, still summing to the amount', () => {
    const r = itemsToSplits([item('sushi', 1000, ['A', 'B', 'C'])], [], 1000, 'A', 'JPY');
    expect(byUser(r.splits)).toEqual({ A: 334, B: 333, C: 333 });
    expect(r.splits.every((s) => Number.isInteger(s.amount))).toBe(true);
  });

  it('rounds a percentage extra to whole yen', () => {
    const items = [item('ramen', 999, ['A', 'B'])];
    expect(reconcile(items, [service10], 1099, 'JPY')).toEqual({
      itemsTotal: 999,
      extrasTotal: 100,
      total: 1099,
      difference: 0,
    });
    const r = itemsToSplits(items, [service10], 1099, 'A', 'JPY');
    expect(r.splits.every((s) => Number.isInteger(s.amount))).toBe(true);
    expect(r.splits.reduce((s, x) => s + x.amount, 0)).toBe(1099);
  });

  it('refuses a fraction of a yen instead of rounding it away', () => {
    expect(() => itemsToSplits([item('gum', 10.5, ['A'])], [], 10.5, 'A', 'JPY')).toThrow(/whole/i);
  });

  it('keeps cents for a two-decimal currency by default', () => {
    expect(byUser(itemsToSplits([item('x', 10, ['A', 'B', 'C'])], [], 10, 'A').splits)).toEqual({
      A: 3.34,
      B: 3.33,
      C: 3.33,
    });
  });
});

describe('callers that bypass the schema (F5a)', () => {
  it('refuses a duplicated userId instead of silently losing money', () => {
    const dup = { id: '1', name: 'x', amount: 10, userIds: ['a', 'a'] };
    expect(() => itemsToSplits([dup], [], 10, 'a')).toThrow(ItemizeDuplicateUserError);
    expect(() => itemsToSplits([dup], [], 10, 'a')).toThrow(/only once/i);
  });

  it('has a typed error for splits that do not add up to the receipt', () => {
    const e = new ItemizeSplitSumError(500, 1000, 2);
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('ItemizeSplitSumError');
    expect(e.message).toMatch(/5\.00.*10\.00/);
  });
});
