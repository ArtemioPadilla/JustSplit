import { decimalsFor } from '@/domain/currency';
import type { PersonBalance } from '@/domain/dashboard';
import { round2 } from '@/domain/ledger';
import type { SummaryExpenseLine } from '@/domain/shareText';
import type { PairwiseSuggestion } from '@/domain/settlements';

/**
 * Glue between the views' own figures and `domain/shareText.ts` (F1b). Every function here
 * reshapes numbers a view already computed (`balancesWithUser`, `netBalances`,
 * `useSuggestions`); none computes a new balance, so a preview can never disagree with the rows.
 */

/** Data older than this is presented with its time ("as of 14:05"), never as current. */
export const STALE_AFTER_MS = 5 * 60_000;

/** A query that never loaded (`0`) or last loaded long ago is stale. */
export function isStaleData(dataUpdatedAt: number, now: number = Date.now()): boolean {
  return dataUpdatedAt <= 0 || now - dataUpdatedAt > STALE_AFTER_MS;
}

/** `112.50 EUR`, in the currency's own decimals (ADR 0020). The wording of an accessible name, not a locale format. */
export function amountWithCode(amount: number, currency: string): string {
  return `${amount.toFixed(decimalsFor(currency))} ${currency}`;
}

/** What a payment dialog records for a row: the debt's own currency when it has one (ADR 0021), else the display currency. */
export function pairAmount(
  suggestion: PairwiseSuggestion,
  displayCurrency: string,
): { amount: number; currency: string } {
  return suggestion.native
    ? { amount: suggestion.native.amount, currency: suggestion.native.currency }
    : { amount: suggestion.amount, currency: displayCurrency };
}

/**
 * The personal view's rows are pairwise from the viewer's side (positive = they owe the viewer).
 * As a zero-sum net map (positive = is owed): each other person is the negative of their row, and
 * the viewer holds the sum.
 */
export function personalNetBalances(
  pairwise: readonly PersonBalance[],
  viewerId: string,
): Record<string, number> {
  const net: Record<string, number> = {};
  let viewer = 0;
  for (const entry of pairwise) {
    net[entry.userId] = round2(-entry.balance) + 0;
    viewer += entry.balance;
  }
  net[viewerId] = round2(viewer);
  return net;
}

/** Breakdown lines for "Include each expense" (the builder caps them at 20). */
export function expenseSummaryLines(
  expenses: readonly { description: string; amount: number; currency: string; paidBy: string }[],
): SummaryExpenseLine[] {
  return expenses.map(({ description, amount, currency, paidBy }) => ({
    description,
    amount,
    currency,
    paidBy,
  }));
}
