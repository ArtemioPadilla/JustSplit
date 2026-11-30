import type { Expense, ExpensePatch } from '@/schemas/expense';

/**
 * The editable fields of an expense, as the form produces them.
 * A plain subset of `Expense`: the diff never invents a field.
 */
export type ExpenseEdit = Pick<
  Expense,
  | 'description'
  | 'amount'
  | 'currency'
  | 'paidBy'
  | 'splitType'
  | 'splits'
  | 'date'
  | 'category'
  | 'notes'
  | 'memberIds'
> &
  // Itemized overflow keys (F5b, ADR 0025): `null` clears a key, absent leaves it alone.
  Pick<ExpensePatch, 'items' | 'itemExtras'>;

/** Structural equality where an `undefined` property equals an absent one (a split's optional `percentage`). */
function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((item, i) => sameValue(item, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((key) =>
      sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
    );
  }
  return a === b;
}

/**
 * The patch that turns `current` into `next`: only the fields that differ
 * (plan B21f). The edit form used to send every field, so saving a stale form
 * silently reverted whatever another editor had changed in the meantime; a
 * diff keeps the untouched fields out of the write. Empty and absent `notes`
 * are the same value.
 */
export function diffExpensePatch(
  current: Partial<ExpenseEdit>,
  next: ExpenseEdit,
): Partial<ExpenseEdit> {
  const patch: Partial<ExpenseEdit> = {};
  for (const key of Object.keys(next) as Array<keyof ExpenseEdit>) {
    const before = key === 'notes' ? current.notes || undefined : current[key];
    const after = key === 'notes' ? next.notes || undefined : next[key];
    if (!sameValue(before, after)) (patch as Record<string, unknown>)[key] = next[key];
  }
  return patch;
}
