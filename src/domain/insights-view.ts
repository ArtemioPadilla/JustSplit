import type { Event } from '@/schemas/event';
import type { Expense } from '@/schemas/expense';
import type { RateCache } from './currency';
import { formatCalendarDate, parseCalendarDate } from './dates';
import {
  monthlyShare,
  paidByTotals,
  shareByCategory,
  tripDaily,
  type CategoryShare,
  type InsightConvert,
  type MonthShare,
  type TripDaily,
} from './insights';
import { round2 } from './ledger';

/**
 * The `/insights` page's view logic (F9b, spec F9 §3): which rows a period and a scope select, and the one
 * `summarizeInsights` the island renders. Every number comes from F9a's `insights.ts`; nothing here does sums of
 * its own beyond adding up F9a's payer totals for the "Total spent" headline.
 *
 * Deliberately returns NO per-member share or consumption (spec §7): `paidBy` is the funding view only.
 */

export type InsightsPeriod = 'this-month' | 'last-month' | 'last-3-months' | 'this-year';

export const INSIGHTS_PERIODS: readonly { value: InsightsPeriod; label: string }[] = [
  { value: 'this-month', label: 'This month' },
  { value: 'last-month', label: 'Last month' },
  { value: 'last-3-months', label: 'Last 3 months' },
  { value: 'this-year', label: 'This year' },
];

export type InsightsScope =
  { kind: 'all' } | { kind: 'group'; id: string } | { kind: 'event'; id: string };

/** "My share" (default) or the whole amounts of the expenses in scope. */
export type InsightsMeasure = 'share' | 'total';

/** Inclusive calendar-date bounds, `YYYY-MM-DD`, which compare correctly as strings. */
export interface DateRange {
  from: string;
  to: string;
}

export function periodRange(period: InsightsPeriod, now: Date = new Date()): DateRange {
  const year = now.getFullYear();
  const month = now.getMonth();
  const monthStart = (offset: number) => new Date(year, month + offset, 1);
  const monthEnd = (offset: number) => new Date(year, month + offset + 1, 0);
  switch (period) {
    case 'this-month':
      return { from: formatCalendarDate(monthStart(0)), to: formatCalendarDate(monthEnd(0)) };
    case 'last-month':
      return { from: formatCalendarDate(monthStart(-1)), to: formatCalendarDate(monthEnd(-1)) };
    case 'last-3-months':
      return { from: formatCalendarDate(monthStart(-2)), to: formatCalendarDate(monthEnd(0)) };
    case 'this-year':
      return {
        from: formatCalendarDate(new Date(year, 0, 1)),
        to: formatCalendarDate(new Date(year, 11, 31)),
      };
  }
}

/** The expenses of a scope, and of a period when a range is given. Unparseable dates fall out of a ranged view. */
export function filterExpenses(
  expenses: readonly Expense[],
  scope: InsightsScope,
  range?: DateRange,
): Expense[] {
  return expenses.filter((expense) => {
    if (scope.kind === 'group' && expense.groupId !== scope.id) return false;
    if (scope.kind === 'event' && expense.eventId !== scope.id) return false;
    if (!range) return true;
    const date = parseCalendarDate(expense.date);
    if (Number.isNaN(date.getTime())) return false;
    const key = formatCalendarDate(date);
    return key >= range.from && key <= range.to;
  });
}

/**
 * The viewer's share, but of the WHOLE amount: lets F9a's personal selectors (which read `splits[]`) total the
 * "Total spent" measure without a second implementation of their grouping and month bucketing.
 */
function asWholeAmount(expense: Expense, uid: string): Expense {
  return { ...expense, splits: [{ userId: uid, amount: expense.amount }] };
}

/** The viewer's converted share of some expenses (the detail pages' "Your share"), plus the ones with no rate. */
export function totalShare(
  expenses: readonly Expense[],
  uid: string,
  convert: InsightConvert,
): { total: number; missingRate: Expense[] } {
  const { total, missingRate } = shareByCategory(expenses, uid, convert);
  return { total, missingRate };
}

export interface InsightsInput {
  expenses: readonly Expense[];
  events: readonly Event[];
  uid: string;
  convert: InsightConvert;
  period: InsightsPeriod;
  scope: InsightsScope;
  measure: InsightsMeasure;
  /** Injectable clock for tests. */
  now?: Date;
}

export interface InsightsSummary {
  range: DateRange;
  /** Expenses in the period and scope. */
  count: number;
  /** The viewer's converted share of them (F9a `shareByCategory().total`). */
  myShare: number;
  /** Whole amounts, converted: the sum of F9a's `paidByTotals`. */
  totalSpent: number;
  /** For the chosen measure, largest first. */
  categories: CategoryShare[];
  /** Twelve months over the scope (not the period), for the chosen measure. */
  months: MonthShare[];
  /** Per-day group cost for an event scope. */
  trip: TripDaily | null;
  /** Funding view; only for a group or event scope with the Total measure. */
  paidBy: { userId: string; total: number }[] | null;
  /** Expenses that could not be converted, listed once; never guessed. */
  missingRate: Expense[];
}

export function summarizeInsights(input: InsightsInput): InsightsSummary {
  const { expenses, events, uid, convert, period, scope, measure } = input;
  const now = input.now ?? new Date();
  const range = periodRange(period, now);
  const inPeriod = filterExpenses(expenses, scope, range);
  const inScope = filterExpenses(expenses, scope);
  const whole = measure === 'total';

  const share = shareByCategory(inPeriod, uid, convert);
  const paid = paidByTotals(inPeriod, convert);
  const categories = whole
    ? shareByCategory(
        inPeriod.map((e) => asWholeAmount(e, uid)),
        uid,
        convert,
      ).categories
    : share.categories;
  const trend = monthlyShare(
    whole ? inScope.map((e) => asWholeAmount(e, uid)) : inScope,
    uid,
    convert,
    { months: 12, now },
  );

  const event = scope.kind === 'event' ? events.find((e) => e.id === scope.id) : undefined;
  const trip = event ? tripDaily(inScope, event, convert) : null;

  const missing = new Map<string, Expense>();
  for (const list of [share.missingRate, paid.missingRate, trend.missingRate, trip?.missingRate]) {
    for (const expense of list ?? [])
      if (!missing.has(expense.id)) missing.set(expense.id, expense);
  }

  return {
    range,
    count: inPeriod.length,
    myShare: share.total,
    totalSpent: round2(paid.payers.reduce((sum, payer) => sum + payer.total, 0)),
    categories,
    months: trend.months,
    trip,
    paidBy: scope.kind !== 'all' && whole ? paid.payers : null,
    missingRate: [...missing.values()],
  };
}

/**
 * The OLDEST cached rate (epoch ms) among the foreign currencies in play, for the "as of" caption: the figure is
 * only as fresh as its stalest rate. Null when nothing foreign is in play or none is cached (fallback table).
 */
export function ratesAsOf(
  cache: RateCache,
  currencies: readonly string[],
  target: string,
): number | null {
  let oldest: number | null = null;
  for (const code of new Set(currencies)) {
    if (code === target) continue;
    const entry = cache.get(code);
    if (!entry) continue;
    oldest = oldest === null ? entry.timestamp : Math.min(oldest, entry.timestamp);
  }
  return oldest;
}
