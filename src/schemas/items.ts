import { z } from 'zod';
import { MAX_AMOUNT } from '@/domain/currency';

/**
 * Itemized-expense overflow keys (F5 spec §4). `items` and `itemExtras` are
 * flat top-level fields on the JustSplit expense; the SchemaMap routes them
 * into the overflow column. They are descriptive only: balances read `splits`.
 */

// Money inputs are decimal units with at most two decimals; anything finer
// could not be materialised into whole cents without silent loss. A
// zero-decimal currency (JPY/KRW, ADR 0020) is checked against its own unit by
// `itemsToSplits`, which knows the currency. MAX_AMOUNT is numeric(14,2).
const isCentExact = (n: number) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;
const money = z
  .number()
  .finite()
  .positive()
  .max(MAX_AMOUNT)
  .refine(isCentExact, 'At most two decimals');

export const MAX_ITEMS = 100;
export const MAX_ITEM_NAME = 60;

export const ItemSchema = z
  .object({
    id: z.string().min(1),
    // Optional in the UI ("Item 3"), so an empty string is allowed.
    name: z.string().max(MAX_ITEM_NAME),
    amount: money,
    quantity: z.number().finite().positive().optional(),
    userIds: z.array(z.string().min(1)).min(1),
    // Per-user unit counts when a line is split by quantity.
    shares: z.record(z.string(), z.number().finite().nonnegative()).optional(),
  })
  .refine((item) => new Set(item.userIds).size === item.userIds.length, {
    message: 'Each person can be listed only once per item.',
    path: ['userIds'],
  })
  .refine(
    (item) => !item.shares || Object.keys(item.shares).every((uid) => item.userIds.includes(uid)),
    {
      message: 'shares may only name users in userIds',
      path: ['shares'],
    },
  );
export type Item = z.infer<typeof ItemSchema>;

export const ItemExtraKindSchema = z.enum(['tax', 'tip', 'service', 'discount']);

export const ItemExtraSchema = z
  .object({
    kind: ItemExtraKindSchema,
    mode: z.enum(['percent', 'amount']),
    // Always positive: a `discount` kind subtracts, nothing else does.
    value: z.number().finite().positive(),
    distribution: z.enum(['proportional', 'equal']),
  })
  .refine((e) => e.mode !== 'percent' || e.value <= 100, {
    message: 'A percentage is at most 100',
    path: ['value'],
  })
  .refine((e) => e.mode !== 'amount' || isCentExact(e.value), {
    message: 'At most two decimals',
    path: ['value'],
  })
  .refine((e) => e.mode !== 'amount' || e.value <= MAX_AMOUNT, {
    message: 'The amount is too large.',
    path: ['value'],
  });
export type ItemExtra = z.infer<typeof ItemExtraSchema>;

export const ItemsSchema = z.array(ItemSchema).max(MAX_ITEMS);
export const ItemExtrasSchema = z.array(ItemExtraSchema).max(20);
