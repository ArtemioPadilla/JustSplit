import type { Expense } from '@/schemas/expense';
import type { Event } from '@/schemas/event';
import { formatCalendarDate, parseCalendarDate } from './dates';
import { round2 } from './ledger';

/**
 * Spending insights (F9a, spec F9 §4): "what did this cost ME?". Pure
 * selectors over rows the viewer can already read; nothing is fetched and no
 * schema changes.
 *
 * Rules every function follows:
 * - Amounts are the viewer's SHARE (`splits[].amount`) for the personal
 *   views, never the whole expense. `paidByTotals` and `tripDaily` are the
 *   funding / group-cost views and use the whole amount.
 * - Settlements are transfers (ADR 0014), never spending, and are not an
 *   input to any function here.
 * - An expense whose amount cannot be converted (the `convert` returns
 *   null/undefined/NaN, or throws) goes to `missingRate`; no guessed value is
 *   ever used (the B16 pattern). Build it from `useDisplayConversion()` with
 *   `fromDisplayConversion`, which honours its `unavailable` list (ADR 0021).
 * - Deliberately NO per-member consumption or share ranking: everything is
 *   about the viewer or the group as a whole.
 */

/**
 * Same shape as ledger's `Convert`, but allowed to say "no rate" by returning
 * null/undefined. A plain `Convert` is assignable to it.
 */
export type InsightConvert = (amount: number, currency: string) => number | null | undefined;

/**
 * Adapts `useDisplayConversion()` (B21d, ADR 0021). Its `convert` hands back the RAW amount for a currency with
 * no rate and lists that currency in `unavailable`; summing the raw amount would be the silent 1:1 rate ADR 0021
 * removed, so those currencies become "no rate" here and land in `missingRate`.
 */
export function fromDisplayConversion(conversion: {
  convert: (amount: number, currency: string) => number;
  unavailable: readonly string[];
}): InsightConvert {
  const unavailable = new Set(conversion.unavailable.map((code) => code.toUpperCase()));
  return (amount, currency) =>
    unavailable.has(currency.toUpperCase()) ? null : conversion.convert(amount, currency);
}

const UNCATEGORIZED = 'Uncategorized';
const MONTH_LABELS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const MAX_MONTHS = 12;
/** Safety cap on a trip's day range so a typo'd end date cannot build a huge array. */
const MAX_TRIP_DAYS = 366;

/** The converted amount, or null when there is no usable rate. */
function tryConvert(convert: InsightConvert, amount: number, currency: string): number | null {
  try {
    const value = convert(amount, currency);
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

function monthKeyOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

// ─── myShare ────────────────────────────────────────────────────────────────

/** The viewer's share of an expense in its own currency; 0 when they are not in the splits. */
export function myShare(expense: Pick<Expense, 'splits'>, uid: string): number {
  let share = 0;
  for (const split of expense.splits) {
    if (split.userId === uid) share += split.amount;
  }
  return share;
}

// ─── shareByCategory ────────────────────────────────────────────────────────

export interface CategoryShare {
  category: string;
  total: number;
  /** Share of the viewer's grand total, 0-100. */
  percentage: number;
}

export interface ShareByCategory {
  categories: CategoryShare[];
  total: number;
  missingRate: Expense[];
}

/** The viewer's share grouped by the free-string category (missing → 'Uncategorized'), largest first. */
export function shareByCategory(
  expenses: readonly Expense[],
  uid: string,
  convert: InsightConvert,
): ShareByCategory {
  const totals = new Map<string, number>();
  const missingRate: Expense[] = [];

  for (const expense of expenses) {
    const share = myShare(expense, uid);
    if (share === 0) continue; // not the viewer's spending, so a missing rate is irrelevant
    const converted = tryConvert(convert, share, expense.currency);
    if (converted === null) {
      missingRate.push(expense);
      continue;
    }
    const category = expense.category?.trim() || UNCATEGORIZED;
    totals.set(category, (totals.get(category) ?? 0) + converted);
  }

  const grand = [...totals.values()].reduce((sum, v) => sum + v, 0);
  const categories = [...totals.entries()]
    .map(([category, total]) => ({
      category,
      total: round2(total),
      percentage: grand > 0 ? round2((total / grand) * 100) : 0,
    }))
    .sort((a, b) => b.total - a.total);

  return { categories, total: round2(grand), missingRate };
}

// ─── monthlyShare ───────────────────────────────────────────────────────────

export interface MonthShare {
  /** Sort/lookup key, e.g. '2026-03'. */
  monthKey: string;
  /** Display label, e.g. 'Mar 2026'. */
  month: string;
  total: number;
  count: number;
}

export interface MonthlyShare {
  months: MonthShare[];
  missingRate: Expense[];
}

export interface MonthlyShareOptions {
  /** How many months, this one inclusive; clamped to 1..12, default 12. */
  months?: number;
  /** Injectable clock for tests. */
  now?: Date;
}

/** The viewer's share per month, oldest first, quiet months included as zero. */
export function monthlyShare(
  expenses: readonly Expense[],
  uid: string,
  convert: InsightConvert,
  options: MonthlyShareOptions = {},
): MonthlyShare {
  const now = options.now ?? new Date();
  const requested = Math.floor(options.months ?? MAX_MONTHS);
  const count = Math.min(
    MAX_MONTHS,
    Math.max(1, Number.isFinite(requested) ? requested : MAX_MONTHS),
  );

  const months: MonthShare[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push({
      monthKey: monthKeyOf(d),
      month: `${MONTH_LABELS[d.getMonth()]} ${d.getFullYear()}`,
      total: 0,
      count: 0,
    });
  }
  const byKey = new Map(months.map((m) => [m.monthKey, m]));
  const raw = new Map<string, number>();
  const missingRate: Expense[] = [];

  for (const expense of expenses) {
    const share = myShare(expense, uid);
    if (share === 0) continue;
    const date = parseCalendarDate(expense.date);
    if (Number.isNaN(date.getTime())) continue;
    const key = monthKeyOf(date);
    const bucket = byKey.get(key);
    if (!bucket) continue; // outside the window
    const converted = tryConvert(convert, share, expense.currency);
    if (converted === null) {
      missingRate.push(expense);
      continue;
    }
    raw.set(key, (raw.get(key) ?? 0) + converted);
    bucket.count += 1;
  }

  for (const month of months) month.total = round2(raw.get(month.monthKey) ?? 0);
  return { months, missingRate };
}

// ─── tripDaily ──────────────────────────────────────────────────────────────

export interface TripDay {
  /** Local calendar date, 'YYYY-MM-DD'. */
  date: string;
  total: number;
  /** `total` divided by the event's member count. */
  perPerson: number;
  count: number;
}

export interface TripDaily {
  days: TripDay[];
  total: number;
  /** Whole-trip cost per person. */
  perPerson: number;
  /** Whole-trip cost per person per day of the range. */
  perPersonPerDay: number;
  missingRate: Expense[];
  /** The event's expenses dated outside its start/end range; not in any day. */
  outsideRange: Expense[];
}

/**
 * Per-day group cost (whole amounts, not the viewer's share) over the event's
 * start..end dates (`startDate ?? date` to `endDate ?? start`), plus cost per
 * person. Only expenses with `eventId === event.id` count. An event with no
 * start date has no days.
 */
export function tripDaily(
  expenses: readonly Expense[],
  event: Event,
  convert: InsightConvert,
): TripDaily {
  const missingRate: Expense[] = [];
  const outsideRange: Expense[] = [];
  const start = event.startDate ?? event.date;
  const startAt = start ? parseCalendarDate(start) : null;
  if (!startAt || Number.isNaN(startAt.getTime())) {
    return { days: [], total: 0, perPerson: 0, perPersonPerDay: 0, missingRate, outsideRange };
  }

  const endParsed = event.endDate ? parseCalendarDate(event.endDate) : startAt;
  const endAt = Number.isNaN(endParsed.getTime()) || endParsed < startAt ? startAt : endParsed;

  const people = Math.max(1, event.memberIds.length);
  const days: TripDay[] = [];
  const byDate = new Map<string, { raw: number; count: number }>();
  // Local-date arithmetic via the Date constructor stays correct across DST and month ends.
  for (let i = 0; i < MAX_TRIP_DAYS; i += 1) {
    const d = new Date(startAt.getFullYear(), startAt.getMonth(), startAt.getDate() + i);
    if (d > endAt) break;
    const key = formatCalendarDate(d);
    byDate.set(key, { raw: 0, count: 0 });
    days.push({ date: key, total: 0, perPerson: 0, count: 0 });
  }

  for (const expense of expenses) {
    if (expense.eventId !== event.id) continue;
    const date = parseCalendarDate(expense.date);
    const bucket = Number.isNaN(date.getTime()) ? undefined : byDate.get(formatCalendarDate(date));
    if (!bucket) {
      outsideRange.push(expense);
      continue;
    }
    const converted = tryConvert(convert, expense.amount, expense.currency);
    if (converted === null) {
      missingRate.push(expense);
      continue;
    }
    bucket.raw += converted;
    bucket.count += 1;
  }

  let grand = 0;
  for (const day of days) {
    const bucket = byDate.get(day.date)!;
    grand += bucket.raw;
    day.total = round2(bucket.raw);
    day.perPerson = round2(bucket.raw / people);
    day.count = bucket.count;
  }

  return {
    days,
    total: round2(grand),
    perPerson: round2(grand / people),
    perPersonPerDay: round2(grand / people / days.length),
    missingRate,
    outsideRange,
  };
}

// ─── paidByTotals ───────────────────────────────────────────────────────────

export interface PaidByTotals {
  /** What each payer fronted (whole amounts), largest first. A funding view, not a consumption one. */
  payers: { userId: string; total: number }[];
  missingRate: Expense[];
}

export function paidByTotals(expenses: readonly Expense[], convert: InsightConvert): PaidByTotals {
  const raw = new Map<string, number>();
  const missingRate: Expense[] = [];

  for (const expense of expenses) {
    const converted = tryConvert(convert, expense.amount, expense.currency);
    if (converted === null) {
      missingRate.push(expense);
      continue;
    }
    raw.set(expense.paidBy, (raw.get(expense.paidBy) ?? 0) + converted);
  }

  const payers = [...raw.entries()]
    .map(([userId, total]) => ({ userId, total: round2(total) }))
    .sort((a, b) => b.total - a.total);
  return { payers, missingRate };
}
