/**
 * Share-summary and reminder text builders (F1a, spec 2026-11-29 §3.3).
 *
 * Pure: no DOM, no network. The locale is always a parameter (never the
 * environment default), and no output ever contains a URL: "Shared from
 * JustSplit" is plain text so there is no tracking and no deep link that
 * would expose ids.
 *
 * Amounts use `Intl.NumberFormat` with the passed locale followed by the
 * ISO code ("1,240.00 EUR"), as the spec templates show; the symbol-based
 * `formatCurrency` has no locale parameter. The decimals follow the currency
 * (`decimalsFor`, ADR 0020: "124,000 JPY"), and a suggestion whose debt is in
 * one currency (`native`, ADR 0021) is stated in that currency, the amount the
 * payment dialog records.
 */
import { decimalsFor } from './currency';
import { BALANCE_TOLERANCE } from './ledger';
import { splitBalances, type PairwiseSuggestion } from './settlements';

const UNKNOWN_NAME = 'Someone';
const MAX_EXPENSE_LINES = 20;
const MINUS = '−';

type DateInput = Date | string;

interface FormatOptions {
  locale: string;
  /** IANA zone for the date/time; defaults to the viewer's zone. Tests pin 'UTC'. */
  timeZone?: string;
}

export interface SummaryExpenseLine {
  description: string;
  amount: number;
  currency: string;
  paidBy: string;
}

export interface ScopeSummaryInput extends FormatOptions {
  title: string;
  asOf: DateInput;
  /** Total in the display currency. */
  total: number;
  expenseCount: number;
  /** Display currency (ISO code). */
  currency: string;
  suggestions: readonly PairwiseSuggestion[];
  /** uid -> net balance (positive = is owed), display currency. */
  balances: Readonly<Record<string, number>>;
  /** uid -> display name; unknown uids render as "Someone". */
  names: Readonly<Record<string, string>>;
  includeExpenses?: readonly SummaryExpenseLine[];
  /** The viewer's view is partial (D5 hint condition). */
  partial?: boolean;
  /** The cache is older than the last refetch window: say "as of <time>". */
  stale?: boolean;
}

export interface ReminderInput extends FormatOptions {
  debtorName: string;
  creditorName: string;
  amount: number;
  currency: string;
  scopeTitle: string;
  tone: 'friendly' | 'neutral';
  asOf: DateInput;
}

export interface OwedNoteInput extends FormatOptions {
  creditorName?: string;
  amount: number;
  currency: string;
  scopeTitle: string;
  asOf: DateInput;
  /** The removable "Sending it soon." sentence; default true. */
  includeClosing?: boolean;
}

function money(amount: number, currency: string, locale: string): string {
  const decimals = decimalsFor(currency);
  const scale = 10 ** decimals;
  const rounded = Math.round(amount * scale) / scale + 0;
  const formatted = new Intl.NumberFormat(locale, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(rounded);
  return `${formatted} ${currency}`;
}

/** A suggested payment: in the debt's own currency when it has one (ADR 0021), else the display currency. */
function suggestionMoney(s: PairwiseSuggestion, currency: string, locale: string): string {
  if (!s.native || s.native.currency.toUpperCase() === currency.toUpperCase())
    return money(s.amount, currency, locale);
  return `${money(s.native.amount, s.native.currency, locale)} (about ${money(s.amount, currency, locale)})`;
}

function toDate(value: DateInput): Date {
  return value instanceof Date ? value : new Date(value);
}

function dateLabel(asOf: DateInput, { locale, timeZone }: FormatOptions): string {
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone,
  }).format(toDate(asOf));
}

function timeLabel(asOf: DateInput, { locale, timeZone }: FormatOptions): string {
  return new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
  }).format(toDate(asOf));
}

export function buildScopeSummary(input: ScopeSummaryInput): string {
  const { locale, currency, names } = input;
  const nameOf = (uid: string) => names[uid] ?? UNKNOWN_NAME;
  const when = input.stale ? timeLabel(input.asOf, input) : dateLabel(input.asOf, input);
  const expenseWord = input.expenseCount === 1 ? 'expense' : 'expenses';

  const out: string[] = [
    `${input.title}, settling up (as of ${when})`,
    `Total spent: ${money(input.total, currency, locale)} across ${input.expenseCount} ${expenseWord}`,
  ];

  const { owes, owed } = splitBalances({ ...input.balances });
  const settled = owes.length === 0 && owed.length === 0 && input.suggestions.length === 0;

  out.push('');
  if (settled) {
    out.push('Everyone is settled up.');
  } else {
    out.push('Suggested payments:');
    for (const s of input.suggestions) {
      if (s.amount < BALANCE_TOLERANCE) continue;
      out.push(
        `• ${nameOf(s.fromUser)} → ${nameOf(s.toUser)}: ${suggestionMoney(s, currency, locale)}`,
      );
    }
    out.push('');
    const parts = [
      ...owed.map(
        (e) =>
          `${nameOf(e.userId)} +${money(e.amount, currency, locale).replace(` ${currency}`, '')}`,
      ),
      ...owes.map(
        (e) =>
          `${nameOf(e.userId)} ${MINUS}${money(e.amount, currency, locale).replace(` ${currency}`, '')}`,
      ),
    ];
    out.push(`Balances: ${parts.join(' · ')}`);
    out.push(
      `Amounts converted to ${currency} at the day's rates; settled payments already subtracted.`,
    );
  }

  const expenses = input.includeExpenses ?? [];
  if (expenses.length > 0) {
    out.push('', 'Expenses:');
    for (const e of expenses.slice(0, MAX_EXPENSE_LINES)) {
      out.push(
        `• ${e.description}: ${money(e.amount, e.currency, locale)}, paid by ${nameOf(e.paidBy)}`,
      );
    }
    if (expenses.length > MAX_EXPENSE_LINES)
      out.push(`…and ${expenses.length - MAX_EXPENSE_LINES} more`);
  }

  if (input.partial) out.push('', 'Based on the expenses shared with me.');
  out.push('Shared from JustSplit');
  return out.join('\n');
}

export function buildReminder(input: ReminderInput): string {
  const amount = money(input.amount, input.currency, input.locale);
  if (input.tone === 'friendly') {
    return (
      `Hi ${input.debtorName}! Quick note from JustSplit: for the ${input.scopeTitle}, ` +
      `your share comes to ${amount} to me (${input.creditorName}). ` +
      `No rush. Whenever suits you. If something looks off, tell me and I'll check.`
    );
  }
  return `${input.scopeTitle}: ${amount} from ${input.debtorName} to ${input.creditorName} (as of ${dateLabel(input.asOf, input)}), per JustSplit.`;
}

/** The debtor -> creditor note ("What I owe"). */
export function buildOwedNote(input: OwedNoteInput): string {
  const base = `${input.scopeTitle}: I owe you ${money(input.amount, input.currency, input.locale)} (as of ${dateLabel(input.asOf, input)}).`;
  return input.includeClosing === false ? base : `${base} Sending it soon.`;
}
