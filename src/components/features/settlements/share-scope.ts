import { decimalsFor } from '@/domain/currency';
import { totalSpent, type PersonBalance } from '@/domain/dashboard';
import {
  netBalances,
  round2,
  type Convert,
  type LedgerExpense,
  type LedgerSettlement,
} from '@/domain/ledger';
import type { SummaryExpenseLine } from '@/domain/shareText';
import type { PairwiseSuggestion } from '@/domain/settlements';
import type { Expense } from '@/schemas/expense';

export interface ScopeFigures {
  /** Total in the display currency. */
  total: number;
  expenseCount: number;
  suggestions: readonly PairwiseSuggestion[];
  /** uid -> net balance (positive = is owed), display currency. */
  balances: Readonly<Record<string, number>>;
  /** Lines for "Include each expense"; absent when the view has none. */
  expenses?: readonly SummaryExpenseLine[];
}

/** What every entry point knows about the data behind the dialog it opens. */
export interface ShareContext {
  /** Cool-down scope: `personal`, `event:<id>`, `friend:<id>` (spec §3.5). */
  scopeKey: string;
  /** "Lisbon trip": what the message calls the scope. */
  title: string;
  /** Display currency (ISO code). */
  currency: string;
  /** The query's `dataUpdatedAt`, for "as of". */
  dataUpdatedAt: number;
  /** The data is older than the freshness threshold (offline is added by the dialog). */
  stale: boolean;
  /** The viewer's view is known to be partial (D5 hint); false when no such signal exists. */
  partial?: boolean;
}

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

/** The oldest `dataUpdatedAt` of several queries; a query without one (never loaded) makes the whole set stale. */
export function oldestUpdate(queries: readonly { dataUpdatedAt?: number }[]): number {
  return Math.min(...queries.map((q) => q.dataUpdatedAt ?? 0));
}

/** The event scope: the same `netBalances` the detail view renders, and the suggestions the settlements page shows. */
export function eventScopeFigures(input: {
  expenses: readonly (Expense & LedgerExpense)[];
  settlements: readonly LedgerSettlement[];
  suggestions: readonly PairwiseSuggestion[];
  convert: Convert;
}): ScopeFigures {
  const { expenses, settlements, suggestions, convert } = input;
  return {
    total: totalSpent([...expenses], convert),
    expenseCount: expenses.length,
    suggestions,
    balances: netBalances(expenses, settlements, convert),
    expenses: expenseSummaryLines(expenses),
  };
}

/** The personal view: pairwise rows from the viewer's side, as the settlements page shows them. */
export function personalScopeFigures(input: {
  expenses: readonly Expense[];
  pairwise: readonly PersonBalance[];
  suggestions: readonly PairwiseSuggestion[];
  viewerId: string;
  convert: Convert;
}): ScopeFigures {
  const { expenses, pairwise, suggestions, viewerId, convert } = input;
  return {
    total: totalSpent([...expenses], convert),
    expenseCount: expenses.length,
    suggestions,
    balances: personalNetBalances(pairwise, viewerId),
    expenses: expenseSummaryLines(expenses),
  };
}
