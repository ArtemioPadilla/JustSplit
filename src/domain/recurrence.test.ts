import { describe, expect, it } from 'vitest';
import {
  describeRecurrence,
  dueItems,
  nextOccurrences,
  occurrences,
  periodKey,
  toICS,
  type Recurrence,
  type TemplateLike,
} from './recurrence';

const monthly = (extra: Partial<Recurrence> = {}): Recurrence => ({
  freq: 'monthly',
  interval: 1,
  start: '2027-01-01',
  ...extra,
});

const tpl = (extra: Partial<TemplateLike> = {}): TemplateLike => ({
  id: 'tpl-secret-id-123',
  description: 'Rent',
  amount: 1200,
  currency: 'EUR',
  recurrence: monthly({ start: '2026-06-01', byMonthDay: 1 }),
  ...extra,
});

describe('occurrences: month-end and leap years', () => {
  it('clamps day 31 to the last day of shorter months', () => {
    expect(
      occurrences(monthly({ start: '2027-01-31', byMonthDay: 31 }), '2027-01-01', '2027-05-31'),
    ).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']);
  });

  it('uses Feb 29 in a leap year and Feb 28 otherwise (2100 is not a leap year)', () => {
    const leap = monthly({ start: '2028-01-31', byMonthDay: 31 });
    expect(occurrences(leap, '2028-02-01', '2028-02-29')).toEqual(['2028-02-29']);
    const century = monthly({ start: '2100-01-31', byMonthDay: 31 });
    expect(occurrences(century, '2100-02-01', '2100-02-28')).toEqual(['2100-02-28']);
  });

  it('-1 is always the last day', () => {
    expect(
      occurrences(monthly({ start: '2027-01-01', byMonthDay: -1 }), '2027-01-01', '2027-04-30'),
    ).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  });

  it('day 30 falls on Feb 29 in a leap year', () => {
    expect(
      occurrences(monthly({ start: '2028-01-30', byMonthDay: 30 }), '2028-02-01', '2028-02-29'),
    ).toEqual(['2028-02-29']);
  });

  it('yearly Feb 29 lands on Feb 28 in common years', () => {
    const rec: Recurrence = { freq: 'yearly', interval: 1, start: '2028-02-29' };
    expect(occurrences(rec, '2028-01-01', '2032-12-31')).toEqual([
      '2028-02-29',
      '2029-02-28',
      '2030-02-28',
      '2031-02-28',
      '2032-02-29',
    ]);
  });

  it('uses the start day when byMonthDay is omitted', () => {
    expect(occurrences(monthly({ start: '2027-01-15' }), '2027-01-01', '2027-03-31')).toEqual([
      '2027-01-15',
      '2027-02-15',
      '2027-03-15',
    ]);
  });

  it('skips a first-month day that falls before the start date', () => {
    expect(
      occurrences(monthly({ start: '2027-01-20', byMonthDay: 5 }), '2027-01-01', '2027-03-31'),
    ).toEqual(['2027-02-05', '2027-03-05']);
  });
});

describe('occurrences: weekly, ISO weeks and the year boundary', () => {
  it('walks weekly across a year boundary', () => {
    const rec: Recurrence = { freq: 'weekly', interval: 1, start: '2026-12-24', byWeekday: 4 };
    expect(occurrences(rec, '2026-12-01', '2027-01-14')).toEqual([
      '2026-12-24',
      '2026-12-31',
      '2027-01-07',
      '2027-01-14',
    ]);
  });

  it('moves to the first matching weekday on or after start', () => {
    // 2027-01-01 is a Friday; byWeekday 1 = Monday.
    const rec: Recurrence = { freq: 'weekly', interval: 1, start: '2027-01-01', byWeekday: 1 };
    expect(nextOccurrences(rec, '2026-12-31', 2)).toEqual(['2027-01-04', '2027-01-11']);
  });

  it('assigns ISO week keys over the boundary', () => {
    const rec: Recurrence = { freq: 'weekly', interval: 1, start: '2026-12-24' };
    expect(periodKey(rec, '2026-12-31')).toBe('2026-W53');
    expect(periodKey(rec, '2027-01-01')).toBe('2026-W53');
    expect(periodKey(rec, '2027-01-04')).toBe('2027-W01');
    expect(periodKey(rec, '2025-12-29')).toBe('2026-W01');
    expect(periodKey(rec, '2026-12-01')).toBe('2026-W49');
  });

  it('keys monthly and yearly periods', () => {
    expect(periodKey(monthly(), '2026-12-09')).toBe('2026-12');
    expect(periodKey({ freq: 'yearly', interval: 1, start: '2026-01-01' }, '2026-12-09')).toBe(
      '2026',
    );
  });
});

describe('occurrences: interval, until and count', () => {
  it('honours interval 2 for weeks and months', () => {
    const w: Recurrence = { freq: 'weekly', interval: 2, start: '2027-01-04', byWeekday: 1 };
    expect(occurrences(w, '2027-01-01', '2027-02-28')).toEqual([
      '2027-01-04',
      '2027-01-18',
      '2027-02-01',
      '2027-02-15',
    ]);
    expect(
      occurrences(monthly({ interval: 2, start: '2027-01-15' }), '2027-01-01', '2027-06-30'),
    ).toEqual(['2027-01-15', '2027-03-15', '2027-05-15']);
  });

  it('includes the until date and stops after it', () => {
    const rec = monthly({ byMonthDay: 1, until: '2027-03-01' });
    expect(occurrences(rec, '2027-01-01', '2028-01-01')).toEqual([
      '2027-01-01',
      '2027-02-01',
      '2027-03-01',
    ]);
  });

  it('stops after count occurrences, even when the window starts later', () => {
    const rec = monthly({ byMonthDay: 1, count: 3 });
    expect(occurrences(rec, '2027-01-01', '2030-01-01')).toEqual([
      '2027-01-01',
      '2027-02-01',
      '2027-03-01',
    ]);
    expect(occurrences(rec, '2027-02-01', '2030-01-01')).toEqual(['2027-02-01', '2027-03-01']);
  });

  it('respects the window bounds inclusively', () => {
    expect(occurrences(monthly({ byMonthDay: 1 }), '2027-02-01', '2027-03-01')).toEqual([
      '2027-02-01',
      '2027-03-01',
    ]);
  });

  it('nextOccurrences returns n dates strictly after the given one', () => {
    expect(nextOccurrences(monthly({ byMonthDay: 1 }), '2027-01-01', 3)).toEqual([
      '2027-02-01',
      '2027-03-01',
      '2027-04-01',
    ]);
    expect(nextOccurrences(monthly({ byMonthDay: 1, count: 2 }), '2026-01-01', 5)).toEqual([
      '2027-01-01',
      '2027-02-01',
    ]);
  });
});

describe('dueItems', () => {
  const today = '2026-12-15';

  it('returns the last three due periods with their dates', () => {
    expect(dueItems([tpl()], [], today)).toEqual([
      { templateId: 'tpl-secret-id-123', period: '2026-10', date: '2026-10-01' },
      { templateId: 'tpl-secret-id-123', period: '2026-11', date: '2026-11-01' },
      { templateId: 'tpl-secret-id-123', period: '2026-12', date: '2026-12-01' },
    ]);
  });

  it('honours a custom lookback', () => {
    expect(dueItems([tpl()], [], today, 1).map((d) => d.period)).toEqual(['2026-12']);
  });

  it('never returns occurrences after today', () => {
    expect(dueItems([tpl()], [], '2026-11-30').map((d) => d.period)).toEqual([
      '2026-09',
      '2026-10',
      '2026-11',
    ]);
    expect(dueItems([tpl({ recurrence: monthly({ start: '2027-01-01' }) })], [], today)).toEqual(
      [],
    );
  });

  it('excludes paused templates', () => {
    expect(dueItems([tpl({ paused: true })], [], today)).toEqual([]);
  });

  it('excludes skipped periods', () => {
    expect(dueItems([tpl({ skipped: ['2026-11'] })], [], today).map((d) => d.period)).toEqual([
      '2026-10',
      '2026-12',
    ]);
  });

  it('excludes periods that already have an expense for that template only', () => {
    const expenses = [
      { templateId: 'tpl-secret-id-123', period: '2026-11' },
      { templateId: 'other', period: '2026-12' },
      { period: '2026-10' },
    ];
    expect(dueItems([tpl()], expenses, today).map((d) => d.period)).toEqual(['2026-10', '2026-12']);
  });

  it('does not dump old debt after a long pause', () => {
    expect(dueItems([tpl()], [], '2027-12-15')).toHaveLength(3);
  });

  it('reports each template separately and respects count', () => {
    const weekly = tpl({
      id: 'w',
      recurrence: { freq: 'weekly', interval: 1, start: '2026-12-01', byWeekday: 2, count: 2 },
    });
    const out = dueItems([weekly, tpl()], [], today);
    expect(out.filter((d) => d.templateId === 'w').map((d) => d.period)).toEqual([
      '2026-W49',
      '2026-W50',
    ]);
    expect(out.filter((d) => d.templateId === 'tpl-secret-id-123')).toHaveLength(3);
  });
});

describe('describeRecurrence', () => {
  it('describes a bounded monthly recurrence', () => {
    expect(describeRecurrence(monthly({ byMonthDay: 1, until: '2027-08-31' }), 'en')).toBe(
      'Every month on the 1st, from 1 Jan 2027 until 31 Aug 2027 (8 times).',
    );
  });

  it('covers intervals, last day, weekdays, years and counts', () => {
    expect(describeRecurrence(monthly({ interval: 2, byMonthDay: -1 }), 'en')).toBe(
      'Every 2 months on the last day, from 1 Jan 2027.',
    );
    expect(
      describeRecurrence({ freq: 'weekly', interval: 1, start: '2027-01-04', byWeekday: 1 }, 'en'),
    ).toBe('Every week on Monday, from 4 Jan 2027.');
    expect(
      describeRecurrence({ freq: 'yearly', interval: 1, start: '2027-03-15', count: 1 }, 'en'),
    ).toBe('Every year on 15 Mar, from 15 Mar 2027 (1 time).');
    expect(describeRecurrence(monthly({ byMonthDay: 22, count: 12 }), 'en')).toBe(
      'Every month on the 22nd, from 1 Jan 2027 (12 times).',
    );
  });
});

describe('toICS', () => {
  const now = new Date(Date.UTC(2026, 11, 1, 10, 30, 5));
  const unfold = (ics: string) => ics.replace(/\r\n[ \t]/g, '');
  const lines = (ics: string) => unfold(ics).split('\r\n').filter(Boolean);

  it('emits a VCALENDAR with one VEVENT, CRLF endings and a DATE start', () => {
    const ics = toICS(tpl(), { now });
    expect(ics.endsWith('\r\n')).toBe(true);
    expect(ics.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    const l = lines(ics);
    expect(l[0]).toBe('BEGIN:VCALENDAR');
    expect(l).toContain('VERSION:2.0');
    expect(l).toContain('BEGIN:VEVENT');
    expect(l).toContain('END:VEVENT');
    expect(l.at(-1)).toBe('END:VCALENDAR');
    expect(l).toContain('DTSTART;VALUE=DATE:20260601');
    expect(l).toContain('DTSTAMP:20261201T103005Z');
    expect(l).toContain('RRULE:FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1');
    expect(l).toContain('SUMMARY:Rent');
  });

  it('writes BYMONTHDAY=-1 for last day and for day 31', () => {
    for (const byMonthDay of [-1, 31]) {
      const l = lines(toICS(tpl({ recurrence: monthly({ byMonthDay }) }), { now }));
      expect(l).toContain('RRULE:FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1');
    }
  });

  it('writes BYDAY, UNTIL and COUNT', () => {
    const w = tpl({
      recurrence: {
        freq: 'weekly',
        interval: 2,
        start: '2027-01-01',
        byWeekday: 1,
        until: '2027-06-30',
      },
    });
    const l = lines(toICS(w, { now }));
    expect(l).toContain('DTSTART;VALUE=DATE:20270104');
    expect(l).toContain('RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;UNTIL=20270630');
    const c = lines(toICS(tpl({ recurrence: monthly({ count: 5 }) }), { now }));
    expect(c.some((x) => x.startsWith('RRULE:') && x.endsWith(';COUNT=5'))).toBe(true);
  });

  it('keeps ids and URLs out and says "Add Rent in JustSplit"', () => {
    const ics = toICS(tpl(), { now });
    expect(ics).not.toContain('tpl-secret-id-123');
    expect(ics).not.toMatch(/https?:|www\./i);
    const text = unfold(ics);
    expect(text).toContain('Add Rent in JustSplit');
    expect(text).toContain('1200.00 EUR');
  });

  it('gives a deterministic UID without the template id', () => {
    const uid = (ics: string) => lines(ics).find((x) => x.startsWith('UID:'));
    const a = uid(toICS(tpl(), { now }));
    expect(a).toMatch(/^UID:[0-9a-f]+@justsplit$/);
    expect(uid(toICS(tpl(), { now: new Date(0) }))).toBe(a);
    expect(a).not.toContain('tpl-secret-id-123');
    expect(uid(toICS(tpl({ description: 'Gym' }), { now }))).not.toBe(a);
  });

  it('escapes text and folds long lines at 75 octets', () => {
    const description = 'Rent, bills; and \\ more\nline ' + 'é'.repeat(80);
    const ics = toICS(tpl({ description, amount: null }), { now });
    const raw = ics.split('\r\n');
    for (const line of raw) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(raw.some((x) => x.startsWith(' '))).toBe(true);
    const summary = lines(ics).find((x) => x.startsWith('SUMMARY:'))!;
    expect(summary).toContain('Rent\\, bills\\; and \\\\ more\\nline ');
    expect(summary).not.toMatch(/�/);
    expect(unfold(ics)).toContain('Amount varies');
  });
});

describe('toICS: B21c currency units (ADR 0020)', () => {
  const now = new Date(Date.UTC(2026, 11, 1, 10, 30, 5));
  const unfold = (ics: string) => ics.replace(/\r\n[ \t]/g, '');

  it('writes a JPY or KRW amount in whole units', () => {
    expect(unfold(toICS(tpl({ amount: 85000, currency: 'JPY' }), { now }))).toContain(
      'Amount: 85000 JPY',
    );
    expect(unfold(toICS(tpl({ amount: 50000, currency: 'KRW' }), { now }))).toContain(
      'Amount: 50000 KRW',
    );
    expect(unfold(toICS(tpl({ amount: 85000, currency: 'JPY' }), { now }))).not.toContain(
      '85000.00',
    );
  });

  it('keeps two decimals for a currency with cents', () => {
    expect(unfold(toICS(tpl({ amount: 12.5, currency: 'MXN' }), { now }))).toContain(
      'Amount: 12.50 MXN',
    );
  });
});
