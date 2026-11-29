import { z } from 'zod';
import { LEGACY_CATEGORY_KEYS } from '@/domain/categories';
import { decimalsFor, MAX_AMOUNT } from '@/domain/currency';
import { SplitTypeSchema } from './expense';

/**
 * The expense form's own react-hook-form + zod schema (plan B10, Spec-DD —
 * `docs/PRINCIPLES.md` §3). Covers the fixed fields only; the split's own
 * cross-field consistency (shares summing to the amount / 100%) is checked
 * separately at submit time via `domain/expenseSplitter#validateSplit` —
 * same validator `ExpenseSplitter` itself uses for its live status, so the
 * two never disagree. `amount` stays a STRING here (never `z.coerce.number()`):
 * validating the raw text against `^\d+(\.\d{1,2})?$` sidesteps float
 * precision entirely for the "at most 2 decimals" rule; callers `Number(...)`
 * it once validated.
 */
export const ExpenseFormValuesSchema = z
  .object({
    // Bounds mirror migration 018 (expenses_text_bounds), said in plain words before the write.
    description: z
      .string()
      .min(1, 'Description is required.')
      .max(200, 'Keep the description to 200 characters or fewer.'),
    amount: z
      .string()
      .min(1, 'Amount is required.')
      .regex(/^\d+(\.\d{1,2})?$/, 'Enter an amount with up to 2 decimals.')
      .refine((value) => Number(value) > 0, 'Amount must be greater than 0.')
      .refine((value) => Number(value) <= MAX_AMOUNT, 'Amount is too large.'),
    currency: z.string().min(1, 'Choose a currency.'),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date.'),
    category: z.enum(LEGACY_CATEGORY_KEYS),
    paidBy: z.string().min(1, 'Choose who paid.'),
    participantIds: z.array(z.string()).min(1, 'Select at least one participant.'),
    splitType: SplitTypeSchema,
    shares: z.record(z.string(), z.number()),
    notes: z.string().max(2000, 'Keep the notes to 2000 characters or fewer.').optional(),
  })
  .superRefine((values, ctx) => {
    // The unit follows the currency: JPY/KRW have no minor unit (B21c).
    if (decimalsFor(values.currency) === 0 && /\./.test(values.amount)) {
      ctx.addIssue({
        code: 'custom',
        path: ['amount'],
        message: `${values.currency} has no decimals. Enter a whole amount.`,
      });
    }
  });

export type ExpenseFormValues = z.infer<typeof ExpenseFormValuesSchema>;
