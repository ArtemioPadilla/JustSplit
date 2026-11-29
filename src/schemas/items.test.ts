import { describe, expect, it } from 'vitest';
import { ItemExtraSchema, ItemSchema, ItemsSchema } from './items';

const item = { id: 'i1', name: 'Wine', amount: 28, userIds: ['a', 'b'] };

describe('ItemSchema', () => {
  it('accepts a minimal item and one split by quantity', () => {
    expect(ItemSchema.safeParse(item).success).toBe(true);
    expect(ItemSchema.safeParse({ ...item, quantity: 3, shares: { a: 2, b: 1 } }).success).toBe(
      true,
    );
  });
  it('rejects empty userIds, non-positive amounts and long names', () => {
    expect(ItemSchema.safeParse({ ...item, userIds: [] }).success).toBe(false);
    expect(ItemSchema.safeParse({ ...item, amount: 0 }).success).toBe(false);
    expect(ItemSchema.safeParse({ ...item, amount: -3 }).success).toBe(false);
    expect(ItemSchema.safeParse({ ...item, name: 'x'.repeat(61) }).success).toBe(false);
    expect(ItemSchema.safeParse({ ...item, name: 'x'.repeat(60) }).success).toBe(true);
  });
  it('rejects sub-cent amounts and shares naming outsiders', () => {
    expect(ItemSchema.safeParse({ ...item, amount: 1.005 }).success).toBe(false);
    expect(ItemSchema.safeParse({ ...item, shares: { z: 1 } }).success).toBe(false);
  });
  it('rejects the same person listed twice, in plain English', () => {
    const r = ItemSchema.safeParse({ ...item, userIds: ['a', 'a'] });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues[0]?.message).toBe('Each person can be listed only once per item.');
      expect(r.error.issues[0]?.path).toEqual(['userIds']);
    }
  });
});

describe('ItemExtraSchema', () => {
  const extra = { kind: 'service', mode: 'percent', value: 10, distribution: 'proportional' };
  it('accepts valid extras and rejects unknown kinds, zero and >100 percent', () => {
    expect(ItemExtraSchema.safeParse(extra).success).toBe(true);
    expect(ItemExtraSchema.safeParse({ ...extra, kind: 'bribe' }).success).toBe(false);
    expect(ItemExtraSchema.safeParse({ ...extra, value: 0 }).success).toBe(false);
    expect(ItemExtraSchema.safeParse({ ...extra, value: 101 }).success).toBe(false);
    expect(ItemExtraSchema.safeParse({ ...extra, mode: 'amount', value: 101 }).success).toBe(true);
  });
});

describe('ItemsSchema', () => {
  it('caps the list at 100 items', () => {
    const make = (n: number) => Array.from({ length: n }, (_, i) => ({ ...item, id: `i${i}` }));
    expect(ItemsSchema.safeParse(make(100)).success).toBe(true);
    expect(ItemsSchema.safeParse(make(101)).success).toBe(false);
  });
});

describe('amount bounds (B21c, ADR 0020: MAX_AMOUNT = numeric(14,2))', () => {
  it('accepts MAX_AMOUNT and rejects anything above it', () => {
    expect(ItemSchema.safeParse({ ...item, amount: 999999999999.99 }).success).toBe(true);
    expect(ItemSchema.safeParse({ ...item, amount: 1e12 }).success).toBe(false);
  });
  it('rejects a fixed extra above MAX_AMOUNT', () => {
    const fixedExtra = { kind: 'tip', mode: 'amount', value: 1e12, distribution: 'equal' };
    expect(ItemExtraSchema.safeParse(fixedExtra).success).toBe(false);
  });
});
