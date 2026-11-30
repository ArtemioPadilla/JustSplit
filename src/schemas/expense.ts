import { z } from 'zod';
import { MAX_AMOUNT } from '../domain/currency';
import { ItemExtrasSchema, ItemsSchema, type Item, type ItemExtra } from './items';
import { optionalColumn } from './nullable-column';
import type {
  Expense as UniversalExpense,
  ExpenseSplit as UniversalExpenseSplit,
  SplitType as UniversalSplitType,
} from '@cyber-eco/types';

/**
 * `expenses` (plan B3, spec D10).
 *
 * Wraps the universal `Expense` (`@cyber-eco/types`) as the JustSplit row
 * type: `groupId` is nullable (event and friend-to-friend expenses exist)
 * and `memberIds` is required (JustSplit always denormalises it for RLS,
 * spec D10), which is the opposite of the universal type's optionality for
 * both fields. `conceptId` / `settledAt` are JustSplit-only top-level
 * fields with no mapped column (`db/migrations/20260928000003_justsplit_tables.sql`)
 * — the SchemaMap (B5a) stores them in the `extra` overflow column and
 * rehydrates them flat; the app never spells `extra` (spec D9/D10).
 * `eventId` is the `event_id` column since B2d (ADR 0013). `category`
 * is a real column and stays a plain string, never a Zod enum (spec D9): an
 * older deployed build must never choke on a category value a newer build
 * introduced.
 */
export const SplitTypeSchema = z.enum(['equal', 'percentage', 'exact']);
export type SplitType = z.infer<typeof SplitTypeSchema>;

export const ExpenseSplitSchema = z.object({
  userId: z.string(),
  amount: z.number(),
  percentage: z.number().optional(),
});
export type ExpenseSplit = z.infer<typeof ExpenseSplitSchema>;

// No `.passthrough()` here on purpose: `.passthrough()` adds a `[k: string]:
// unknown` index signature to the inferred type, and TS's structural
// assignability check requires a *named* index signature on the source side
// too (not just structurally-compatible properties) — which would make the
// `_ExpectTrue` guard below fail even when every field genuinely matches.
// The exported, passthrough `ExpenseSchema` is derived from this shape.
const ExpenseShapeSchema = z.object({
  id: z.string(),
  // D10: nullable in JustSplit (event and friend-to-friend expenses have no group).
  groupId: z.string().nullable(),
  description: z.string(),
  amount: z.number(),
  currency: z.string(),
  paidBy: z.string(),
  splitType: SplitTypeSchema,
  splits: z.array(ExpenseSplitSchema),
  date: z.string(),
  // Real column; stays a free string forever (spec D9) — never an enum.
  category: optionalColumn(),
  tags: z.array(z.string()).optional(),
  notes: optionalColumn(),
  images: z.array(z.string()).optional(),
  source: optionalColumn(),
  transactionId: optionalColumn(),
  // D10: required in JustSplit (RLS membership mirror reads it on every row).
  memberIds: z.array(z.string()).min(1),
  createdBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string().optional(),
  // A real, nullable column since B2d (ADR 0013): an unlinked row reads back `null`.
  eventId: z.string().nullish(),
  // JustSplit-only top-level fields (overflow keys, no mapped column).
  conceptId: z.string().optional(),
  // LEGACY and READ-ONLY (plan B14a, ADR 0014). Kept in case rows carrying it ever arrive (no
  // Firestore import is planned, plan B20; if one is ever added, carry either this or the covering
  // settlements, never both): an expense with `settledAt != null` counts as fully settled and is excluded from
  // every balance (`domain/ledger.ts`), so imported data stays correct. NOTHING in the Astro app
  // writes it any more: settling up is a `settlements` row, a payment on a ledger, never a mark on
  // an expense (a per-expense flag is wrong for any expense with three or more people, for partial
  // payments and for debt-simplified suggestions).
  settledAt: z.string().nullable().optional(),
  // Itemized expenses (F5, ADR 0025): JustSplit-only overflow keys, flat at the top level; the SchemaMap routes
  // them into the overflow column and the app never spells that column. DESCRIPTIVE ONLY: no policy inspects them
  // (ADR 0002) and balances read `splits`. A READ tolerates a malformed value (`.catch`) by treating it as absent,
  // so one bad row can neither break a list nor change money; a WRITE is strict (`CreateExpenseInputSchema`).
  // `null` is how a patch clears a key: the overflow merge cannot delete, only overwrite.
  items: ItemsSchema.nullish()
    .transform((value) => value ?? undefined)
    .catch(undefined)
    .optional(),
  itemExtras: ItemExtrasSchema.nullish()
    .transform((value) => value ?? undefined)
    .catch(undefined)
    .optional(),
});

export const ExpenseSchema = ExpenseShapeSchema
  // Never `.strict()`: an unknown top-level key (a future Track D field, or a
  // row written by a newer build) must survive a parse on an older build.
  .loose();

export type Expense = z.infer<typeof ExpenseSchema>;
type _ExpenseShape = z.infer<typeof ExpenseShapeSchema>;

/**
 * A partial update of an expense (`repos.expenses.update`). Differs from `Partial<Expense>` only in that the two
 * itemized overflow keys may be `null`: an overflow merge cannot delete a key, so clearing it means overwriting
 * it with `null`, which a read treats as absent (ADR 0025). Built from the shape (no index signature) so `Omit` keeps
 * the known keys.
 */
export type ExpensePatch = Partial<Omit<_ExpenseShape, 'items' | 'itemExtras'>> & {
  items?: Item[] | null;
  itemExtras?: ItemExtra[] | null;
};

/**
 * Compile-time guard: every universal `Expense` field (besides the D10
 * `groupId`/`memberIds` overrides) must still be assignable from the
 * JustSplit row type, so a schema drift from `@cyber-eco/types` fails
 * `npm run type-check` instead of silently dropping a field. Not a runtime
 * check — `_ExpectTrue` never resolves at runtime.
 */
type _ExpectTrue<T extends true> = T;
export type _UniversalExpenseFieldsCovered = _ExpectTrue<
  Omit<UniversalExpense, 'groupId' | 'memberIds'> extends Omit<
    _ExpenseShape,
    'groupId' | 'memberIds' | 'eventId' | 'conceptId' | 'settledAt' | 'items' | 'itemExtras'
  >
    ? true
    : false
>;
export type _ExpenseSplitCovered = _ExpectTrue<
  UniversalExpenseSplit extends ExpenseSplit ? true : false
>;
export type _SplitTypeCovered = _ExpectTrue<UniversalSplitType extends SplitType ? true : false>;

/**
 * Write-input schema (plan B3): `.omit()`s the spec-D9 forward-compatible
 * `conceptId` field that nobody writes before Track D, plus `settledAt`
 * (legacy and read-only since B14a, ADR 0014: nothing in the app writes it) and the server-assigned `id`/`createdAt`/
 * `updatedAt`. `eventId` stays writable: B10 writes it from `?event=` at
 * create time, so it predates Track D and is not one of the omitted fields.
 * `category` also stays writable as of plan B10 (the create form's category
 * select writes one of the five `LEGACY_CATEGORY_KEYS`; it is a real column,
 * spec D9, so this was never an overflow-key question) — Track D issue D1
 * deletes the remaining `conceptId` omit once it gains a real write path.
 */
export const CreateExpenseInputSchema = ExpenseSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  conceptId: true,
  settledAt: true,
})
  // F5b: strict here, unlike the tolerant read above. `.optional()` (no null): a create never clears anything.
  .extend({ items: ItemsSchema.optional(), itemExtras: ItemExtrasSchema.optional() })
  .superRefine((input, ctx) => {
    // Write-side only (B21c): rows already stored are never re-judged by this. A
    // negative share would make its owner a creditor and invert the debt; the
    // ceiling is what `numeric(14,2)` holds, so the person gets a reason, not a
    // generic save failure. RLS stays the authority; this is the early, honest no.
    if (input.amount > MAX_AMOUNT) {
      ctx.addIssue({ code: 'custom', path: ['amount'], message: 'amount is too large' });
    }
    input.splits.forEach((split, index) => {
      if (!Number.isFinite(split.amount) || split.amount < 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['splits', index, 'amount'],
          message: 'a share cannot be negative',
        });
      }
    });
  });
export type CreateExpenseInput = z.infer<typeof CreateExpenseInputSchema>;
