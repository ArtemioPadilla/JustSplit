import * as React from 'react';
import { decimalsFor } from '@/domain/currency';
import { explainShare, itemsToSplits } from '@/domain/itemize';
import type { Expense } from '@/schemas/expense';
import type { Item, ItemExtra } from '@/schemas/items';
import { EXTRA_KIND_LABELS } from './itemized-shared';

export interface ExpenseItemsProps {
  expense: Expense;
  /** Display names by user id; anyone missing (not a co-member, so `find_profiles_by_ids` hides them) is "Someone". */
  names: Record<string, string>;
  /** The signed-in user: gets the "How your share was computed" disclosure when they are on a line. */
  viewerId?: string;
  /** Where "Edit" goes (already base-prefixed by the caller). */
  editHref: string;
}

/** Same unit as the split: half of the smallest unit of the currency is the tolerance for "the same amount". */
function sameSplits(
  recomputed: { userId: string; amount: number }[],
  saved: { userId: string; amount: number }[],
  currency: string,
): boolean {
  const half = 0.5 / 10 ** decimalsFor(currency);
  const a = new Map(recomputed.map((s) => [s.userId, s.amount]));
  const b = new Map(saved.map((s) => [s.userId, s.amount]));
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    if (Math.abs((a.get(id) ?? 0) - (b.get(id) ?? 0)) >= half) return false;
  }
  return true;
}

function extraLabel(extra: ItemExtra, currency: string): string {
  const kind = EXTRA_KIND_LABELS[extra.kind];
  return extra.mode === 'percent'
    ? `${kind} ${extra.value}%`
    : `${kind} ${extra.value.toFixed(decimalsFor(currency))}`;
}

/**
 * The expense detail's itemized section (F5b, spec F5 §3-§4): the items with who had each, and for the viewer a
 * disclosure of how their share was computed.
 *
 * `items` is descriptive and unprotected: no policy inspects the overflow column (ADR 0002), so a member could
 * have saved items that disagree with `splits`. This recomputes the splits from the items and, when they differ
 * from the saved ones, says so and offers Edit. It never fixes anything and never presents numbers from
 * untrusted items as the viewer's share: the saved split is what counts (balances read only `splits`).
 */
export function ExpenseItems({ expense, names, viewerId, editHref }: ExpenseItemsProps) {
  const items: Item[] | undefined = expense.items;
  if (!items || items.length === 0) return null;

  const extras: ItemExtra[] = expense.itemExtras ?? [];
  const { currency } = expense;
  const decimals = decimalsFor(currency);
  const money = (n: number) => n.toFixed(decimals);
  const nameOf = (id: string): string => names[id] ?? 'Someone';
  const itemName = (item: Item, index: number): string => item.name.trim() || `Item ${index + 1}`;

  let matches = false;
  try {
    const recomputed = itemsToSplits(items, extras, expense.amount, expense.paidBy, currency);
    matches = sameSplits(recomputed.splits, expense.splits, currency);
  } catch {
    // A mismatch, a negative share, a unit the currency lacks: all the same to a reader, the items do not hold up.
    matches = false;
  }

  const viewerOnALine =
    viewerId !== undefined && items.some((item) => item.userIds.includes(viewerId));
  const explanation =
    matches && viewerOnALine
      ? explainShare(items, extras, viewerId, expense.paidBy, currency)
      : null;

  return (
    <section className="flex flex-col gap-3" aria-labelledby="expense-items-heading">
      <h2 id="expense-items-heading" className="text-sm font-medium text-muted-foreground">
        Items
      </h2>

      {!matches && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border bg-muted px-3 py-2 text-sm">
          <p className="text-foreground">
            {"These items don't match the saved split. The saved split is what counts."}
          </p>
          <a href={editHref} className="font-medium underline underline-offset-2">
            Edit
          </a>
        </div>
      )}

      <div className="overflow-x-auto">
        <table aria-label="Items" className="w-full text-sm">
          <thead>
            <tr className="text-left text-muted-foreground">
              <th scope="col" className="py-1 pr-3 font-medium">
                Item
              </th>
              <th scope="col" className="py-1 pr-3 text-right font-medium">
                Price
              </th>
              <th scope="col" className="py-1 font-medium">
                Who had it
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((item, index) => (
              <tr key={item.id} className="border-t border-border align-top">
                <th scope="row" className="py-2 pr-3 text-left font-normal text-foreground">
                  {itemName(item, index)}
                </th>
                <td className="py-2 pr-3 text-right tabular-nums text-foreground">
                  {money(item.amount)}
                </td>
                <td className="py-2">
                  <ul className="flex flex-wrap gap-1">
                    {item.userIds.map((id) => (
                      <li
                        key={id}
                        className="rounded-full border border-border px-2 py-0.5 text-xs text-foreground"
                      >
                        {nameOf(id)}
                        {item.shares?.[id] !== undefined && item.shares[id] !== 1
                          ? ` ×${item.shares[id]}`
                          : ''}
                      </li>
                    ))}
                  </ul>
                </td>
              </tr>
            ))}
            {extras.map((extra, index) => (
              <tr key={`extra-${index}`} className="border-t border-border text-muted-foreground">
                <th scope="row" className="py-2 pr-3 text-left font-normal">
                  {extraLabel(extra, currency)}
                </th>
                <td />
                <td className="py-2">
                  {extra.distribution === 'equal' ? 'Shared equally' : 'Shared in proportion'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="text-xs text-muted-foreground">
        Items are noted by whoever saved the expense and are visible to everyone who can see it. The
        saved split is what counts for balances.
      </p>

      {explanation && (
        <details className="rounded-md border border-border px-3 py-2 text-sm">
          <summary className="cursor-pointer font-medium text-foreground">
            How your share was computed
          </summary>
          <dl className="mt-2 flex flex-col gap-1">
            {explanation.lines.map((line) => {
              const index = items.findIndex((item) => item.id === line.itemId);
              return (
                <div key={line.itemId} className="flex justify-between gap-4">
                  <dt className="text-foreground">{itemName(items[index]!, index)}</dt>
                  <dd className="tabular-nums text-muted-foreground">{money(line.amount)}</dd>
                </div>
              );
            })}
            {explanation.extras.map((extra, index) =>
              extra.amount === 0 ? null : (
                <div key={`extra-${index}`} className="flex justify-between gap-4">
                  <dt className="text-foreground">{EXTRA_KIND_LABELS[extra.kind]}</dt>
                  <dd className="tabular-nums text-muted-foreground">{money(extra.amount)}</dd>
                </div>
              ),
            )}
            <div className="flex justify-between gap-4 border-t border-border pt-1 font-medium">
              <dt className="text-foreground">Your share</dt>
              <dd className="tabular-nums text-foreground">{money(explanation.total)}</dd>
            </div>
          </dl>
          <p className="mt-2 text-xs text-muted-foreground">
            Amounts are worked out in the smallest unit of {currency}; a leftover unit goes to
            whoever paid.
          </p>
        </details>
      )}
    </section>
  );
}
