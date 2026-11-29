import { describe, expect, it } from 'vitest';
import { decimalsFor, MAX_AMOUNT } from './currency';
import { materializeSplits } from './expenseCalculator';
import { validateSplit } from './expenseSplitter';

/**
 * B21c behaviour contract: a split can never hold a negative, non-finite or
 * sub-unit share; the unit follows the currency (JPY/KRW have no minor unit);
 * the "left to assign" sentence is truthful and names the currency.
 */
describe('decimalsFor / MAX_AMOUNT', () => {
  it('JPY and KRW have no minor unit, everything else has two', () => {
    expect(decimalsFor('JPY')).toBe(0);
    expect(decimalsFor('KRW')).toBe(0);
    expect(decimalsFor('USD')).toBe(2);
    expect(decimalsFor('XXX')).toBe(2);
  });
  it('MAX_AMOUNT is the largest value a numeric(14,2) column holds', () => {
    expect(MAX_AMOUNT).toBe(999999999999.99);
  });
});

describe('validateSplit rejects shares that would invert or blur the debt', () => {
  const ids = ['a', 'b'];
  it('rejects a negative percentage even when the sum is 100', () => {
    const v = validateSplit('percentage', 100, ids, { a: 150, b: -50 });
    expect(v.valid).toBe(false);
    expect(v.message).toBe('Shares cannot be negative.');
  });
  it('rejects a negative exact share even when the sum matches', () => {
    expect(validateSplit('exact', 100, ids, { a: 150, b: -50 }).valid).toBe(false);
  });
  it('rejects NaN and Infinity shares', () => {
    expect(validateSplit('exact', 100, ids, { a: Number.NaN, b: 100 }).valid).toBe(false);
    expect(validateSplit('exact', 100, ids, { a: Infinity, b: 100 }).valid).toBe(false);
  });
  it('rejects an exact share with fractions of a cent', () => {
    const v = validateSplit('exact', 100, ['a', 'b', 'c'], { a: 33.333, b: 33.333, c: 33.334 });
    expect(v.valid).toBe(false);
    expect(v.message).toBe('Shares must be whole cents.');
  });
  it('rejects an exact JPY share with a fraction of a yen', () => {
    const v = validateSplit('exact', 10, ids, { a: 5.5, b: 4.5 }, 'JPY');
    expect(v.valid).toBe(false);
    expect(v.message).toBe('Shares must be whole yen.');
  });
  it('still accepts a plain balanced split', () => {
    expect(validateSplit('exact', 100, ids, { a: 60, b: 40 }).valid).toBe(true);
    expect(validateSplit('percentage', 100, ids, { a: 60, b: 40 }).valid).toBe(true);
  });
});

describe('validateSplit messages', () => {
  it('shows two decimals for a percentage remainder so 33.33 x3 is not "0.0% left"', () => {
    const v = validateSplit('percentage', 100, ['a', 'b', 'c'], { a: 33.33, b: 33.33, c: 33.33 });
    expect(v.valid).toBe(false);
    expect(v.message).toBe('0.01% left to assign');
  });
  it('names the expense currency instead of a hard-coded dollar sign', () => {
    expect(validateSplit('exact', 10, ['a', 'b'], { a: 2, b: 3 }, 'EUR').message).toBe(
      'EUR 5.00 left to assign',
    );
    expect(validateSplit('exact', 10, ['a', 'b'], { a: 8, b: 5 }, 'MXN').message).toBe(
      'MXN 3.00 over the total',
    );
    expect(validateSplit('exact', 10, ['a', 'b'], { a: 2, b: 3 }, 'JPY').message).toBe(
      'JPY 5 left to assign',
    );
  });
});

describe('materializeSplits honours the currency minor unit', () => {
  it('splits JPY into whole yen, remainder on the payer', () => {
    const splits = materializeSplits(
      100,
      { splitType: 'equal', participantIds: ['a', 'b', 'c'], payerId: 'a' },
      'JPY',
    );
    expect(splits.map((s) => s.amount)).toEqual([34, 33, 33]);
  });
  it('keeps two decimals for USD', () => {
    const splits = materializeSplits(
      100,
      { splitType: 'equal', participantIds: ['a', 'b', 'c'], payerId: 'a' },
      'USD',
    );
    expect(splits.map((s) => s.amount)).toEqual([33.34, 33.33, 33.33]);
  });
});
