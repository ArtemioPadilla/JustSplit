/**
 * Recurring-expense domain module (F3b, spec F3 §3.3, §3.4, §4.1-§4.3).
 *
 * Pure code: no storage, no network, no clock. It works on a minimal
 * `TemplateLike` so it does not care which table (or Track D concept) holds
 * the template. Dates are `YYYY-MM-DD` calendar strings, parsed and formatted
 * with the local helpers in `./dates` (never `toISOString`), so results do not
 * depend on the viewer's time zone.
 */
import { decimalsFor } from './currency';
import { formatCalendarDate, parseCalendarDate } from './dates';

export type Recurrence = {
  freq: 'weekly' | 'monthly' | 'yearly';
  interval: number;
  /** 1..31, or -1 for the last day. Days past the month's end clamp to its last day. */
  byMonthDay?: number;
  /** 0..6, 0 = Sunday (same as `Date.getDay`). */
  byWeekday?: number;
  start: string;
  until?: string;
  count?: number;
};

export type TemplateLike = {
  id: string;
  description: string;
  amount: number | null;
  currency: string;
  recurrence: Recurrence;
  paused?: boolean;
  skipped?: string[];
};

export type DueItem = { templateId: string; period: string; date: string };

// Safety net against absurd inputs (count is capped at 120 by the schema).
const MAX_STEPS = 5000;

const daysInMonth = (year: number, monthIndex: number): number =>
  new Date(year, monthIndex + 1, 0).getDate();

const addDays = (date: Date, days: number): Date =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

const stepInterval = (rec: Recurrence): number => Math.max(1, Math.floor(rec.interval) || 1);

/** Day of month for a month, honouring -1 and clamping 29..31 into short months. */
function dayInMonth(wanted: number, year: number, monthIndex: number): number {
  const last = daysInMonth(year, monthIndex);
  return wanted === -1 ? last : Math.min(Math.max(wanted, 1), last);
}

/**
 * Every occurrence in order, honouring until/count. `count` counts emitted
 * occurrences only (a first-month day before `start` is not one).
 */
function* iterate(rec: Recurrence): Generator<string> {
  const start = parseCalendarDate(rec.start);
  const step = stepInterval(rec);
  let emitted = 0;
  for (let n = 0; n < MAX_STEPS; n++) {
    if (rec.count !== undefined && emitted >= rec.count) return;
    let date: Date;
    if (rec.freq === 'weekly') {
      const weekday = rec.byWeekday ?? start.getDay();
      const first = addDays(start, (weekday - start.getDay() + 7) % 7);
      date = addDays(first, 7 * step * n);
    } else if (rec.freq === 'monthly') {
      const index = start.getMonth() + n * step;
      const year = start.getFullYear() + Math.floor(index / 12);
      const month = index % 12;
      date = new Date(year, month, dayInMonth(rec.byMonthDay ?? start.getDate(), year, month));
    } else {
      const year = start.getFullYear() + n * step;
      const month = start.getMonth();
      date = new Date(year, month, dayInMonth(rec.byMonthDay ?? start.getDate(), year, month));
    }
    const text = formatCalendarDate(date);
    if (rec.until !== undefined && text > rec.until) return;
    if (text < rec.start) continue;
    emitted++;
    yield text;
  }
}

/** Occurrence dates within [from, to], both inclusive. */
export function occurrences(rec: Recurrence, from: string, to: string): string[] {
  const out: string[] = [];
  for (const date of iterate(rec)) {
    if (date > to) break;
    if (date >= from) out.push(date);
  }
  return out;
}

/** The next `n` occurrences strictly after `after`. */
export function nextOccurrences(rec: Recurrence, after: string, n: number): string[] {
  const out: string[] = [];
  if (n <= 0) return out;
  for (const date of iterate(rec)) {
    if (date <= after) continue;
    out.push(date);
    if (out.length >= n) break;
  }
  return out;
}

/** ISO 8601 week key, e.g. 2026-12-31 and 2027-01-01 are both '2026-W53'. */
function isoWeekKey(date: Date): string {
  const isoDay = date.getDay() || 7;
  // The Thursday of this week decides which ISO year the week belongs to.
  const thursday = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 4 - isoDay);
  const year = thursday.getFullYear();
  const dayOfYear =
    Math.round(
      (Date.UTC(year, thursday.getMonth(), thursday.getDate()) - Date.UTC(year, 0, 1)) / 86_400_000,
    ) + 1;
  return `${year}-W${String(Math.ceil(dayOfYear / 7)).padStart(2, '0')}`;
}

/** '2026-12' monthly, '2026-W49' weekly, '2026' yearly. */
export function periodKey(rec: Recurrence, date: string): string {
  const d = parseCalendarDate(date);
  if (rec.freq === 'weekly') return isoWeekKey(d);
  if (rec.freq === 'monthly') {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }
  return String(d.getFullYear());
}

/**
 * Periods due to add: occurrence on or before `today`, among the last
 * `lookbackPeriods` occurrences, not skipped, not already booked. Paused
 * templates yield nothing. Sorted by date, then template id.
 */
export function dueItems(
  templates: TemplateLike[],
  expenses: { templateId?: string; period?: string }[],
  today: string,
  lookbackPeriods = 3,
): DueItem[] {
  const booked = new Set<string>();
  for (const e of expenses) {
    if (e.templateId !== undefined && e.period !== undefined) {
      booked.add(`${e.templateId}\u0000${e.period}`);
    }
  }
  const out: DueItem[] = [];
  for (const t of templates) {
    if (t.paused === true) continue;
    const skipped = new Set(t.skipped ?? []);
    const past = occurrences(t.recurrence, t.recurrence.start, today);
    const window = lookbackPeriods > 0 ? past.slice(-lookbackPeriods) : [];
    for (const date of window) {
      const period = periodKey(t.recurrence, date);
      if (skipped.has(period) || booked.has(`${t.id}\u0000${period}`)) continue;
      out.push({ templateId: t.id, period, date });
    }
  }
  return out.sort(
    (a, b) => a.date.localeCompare(b.date) || a.templateId.localeCompare(b.templateId),
  );
}

// ---------------------------------------------------------------------------
// Human sentence
// ---------------------------------------------------------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'}`;
}

function writeDate(date: string): string {
  const d = parseCalendarDate(date);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/**
 * English sentence for the editor preview. Only English wording exists, so the
 * locale is accepted for the call-site contract but does not change the text yet.
 */
export function describeRecurrence(rec: Recurrence, _locale: string): string {
  const step = stepInterval(rec);
  const start = parseCalendarDate(rec.start);
  const day = rec.byMonthDay ?? start.getDate();
  const dayText = day === -1 ? 'the last day' : `the ${ordinal(day)}`;
  let head: string;
  if (rec.freq === 'weekly') {
    const weekday = WEEKDAYS[rec.byWeekday ?? start.getDay()];
    head = `Every ${step === 1 ? 'week' : `${step} weeks`} on ${weekday}`;
  } else if (rec.freq === 'monthly') {
    head = `Every ${step === 1 ? 'month' : `${step} months`} on ${dayText}`;
  } else {
    const monthText =
      day === -1
        ? `the last day of ${MONTHS[start.getMonth()]}`
        : `${day} ${MONTHS[start.getMonth()]}`;
    head = `Every ${step === 1 ? 'year' : `${step} years`} on ${monthText}`;
  }
  let sentence = `${head}, from ${writeDate(rec.start)}`;
  if (rec.until !== undefined) sentence += ` until ${writeDate(rec.until)}`;
  if (rec.until !== undefined || rec.count !== undefined) {
    let total = 0;
    for (const _ of iterate(rec)) total++;
    sentence += ` (${total} ${total === 1 ? 'time' : 'times'})`;
  }
  return `${sentence}.`;
}

// ---------------------------------------------------------------------------
// ICS export
// ---------------------------------------------------------------------------

const ICS_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

const icsDate = (date: string): string => date.replace(/-/g, '');

function escapeText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/** Fold at 75 octets without splitting a UTF-8 sequence; continuations start with a space. */
function fold(line: string): string {
  const encoder = new TextEncoder();
  const parts: string[] = [];
  let current = '';
  let used = 0;
  for (const char of line) {
    const size = encoder.encode(char).length;
    const limit = parts.length === 0 ? 75 : 74;
    if (used + size > limit) {
      parts.push(current);
      current = '';
      used = 0;
    }
    current += char;
    used += size;
  }
  parts.push(current);
  return parts.join('\r\n ');
}

/** Two FNV-1a passes (different seeds) give a stable 16-hex-digit digest. */
function hashHex(input: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0xdeadbeef;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x85ebca6b) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

function stamp(now: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return (
    `${p(now.getUTCFullYear(), 4)}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}` +
    `T${p(now.getUTCHours())}${p(now.getUTCMinutes())}${p(now.getUTCSeconds())}Z`
  );
}

function rrule(rec: Recurrence, firstDate: string): string {
  const start = parseCalendarDate(firstDate);
  const parts = [`FREQ=${rec.freq.toUpperCase()}`, `INTERVAL=${stepInterval(rec)}`];
  if (rec.freq === 'weekly') {
    parts.push(`BYDAY=${ICS_DAYS[rec.byWeekday ?? start.getDay()]}`);
  } else {
    if (rec.freq === 'yearly') parts.push(`BYMONTH=${start.getMonth() + 1}`);
    const day = rec.byMonthDay ?? parseCalendarDate(rec.start).getDate();
    if (day === -1 || day >= 31) {
      parts.push('BYMONTHDAY=-1');
    } else if (day >= 29) {
      // RFC 5545 skips months without that day; "last of 28..day" clamps like occurrences() does.
      const days = Array.from({ length: day - 27 }, (_, i) => 28 + i).join(',');
      parts.push(`BYMONTHDAY=${days}`, 'BYSETPOS=-1');
    } else {
      parts.push(`BYMONTHDAY=${day}`);
    }
  }
  if (rec.until !== undefined) parts.push(`UNTIL=${icsDate(rec.until)}`);
  if (rec.count !== undefined) parts.push(`COUNT=${rec.count}`);
  return `RRULE:${parts.join(';')}`;
}

/**
 * One VEVENT with an RRULE mirroring the recurrence. Contains the description,
 * amount and the plain text "JustSplit" only: no template id, no URL. The UID
 * is a hash of the content, so re-exporting replaces rather than duplicates.
 * `now` is injected for DTSTAMP to keep the function pure.
 */
export function toICS(template: TemplateLike, opts: { now: Date }): string {
  const rec = template.recurrence;
  const first =
    nextOccurrences(rec, formatCalendarDate(addDays(parseCalendarDate(rec.start), -1)), 1)[0] ??
    rec.start;
  const amount =
    template.amount === null
      ? 'Amount varies'
      : `Amount: ${template.amount.toFixed(decimalsFor(template.currency))} ${template.currency}`;
  const description = `Add ${template.description} in JustSplit\n${amount}`;
  const uid = hashHex(
    JSON.stringify([template.description, template.amount, template.currency, rec]),
  );
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//JustSplit//Recurring expenses//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${uid}@justsplit`,
    `DTSTAMP:${stamp(opts.now)}`,
    `DTSTART;VALUE=DATE:${icsDate(first)}`,
    rrule(rec, first),
    `SUMMARY:${escapeText(template.description)}`,
    `DESCRIPTION:${escapeText(description)}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.map(fold).join('\r\n') + '\r\n';
}
