// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AuthUser } from '@cyber-eco/types';
import type { Event } from '@/schemas/event';
import type { Expense } from '@/schemas/expense';
import type { ExpenseGroup } from '@/schemas/group';
import { $authReady, $profile, $user } from '@/stores/session';
import { filterExpenses, periodRange, summarizeInsights } from '@/domain/insights-view';
import { formatCurrency, formatDate } from '@/domain/formatters';

/**
 * InsightsIsland (F9b) — the `/insights` route island. Auth components are pass-throughs (their suites cover
 * them); every data hook is mocked, so this file proves THIS island: the numbers on screen are F9a's, the pickers
 * and the measure toggle drive them, every chart has a table with the same numbers, a missing rate is listed
 * rather than guessed, and nothing compares members.
 */
vi.mock('./AuthIsland', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('./AuthGate', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const { useExpenses, useEvents, useGroups, useProfiles, useDisplayConversion } = vi.hoisted(() => ({
  useExpenses: vi.fn(),
  useEvents: vi.fn(),
  useGroups: vi.fn(),
  useProfiles: vi.fn(),
  useDisplayConversion: vi.fn(),
}));
vi.mock('@/lib/data/hooks/useExpenses', () => ({ useExpenses }));
vi.mock('@/lib/data/hooks/useEvents', () => ({ useEvents }));
vi.mock('@/lib/data/hooks/useGroups', () => ({ useGroups }));
vi.mock('@/lib/data/hooks/useProfiles', () => ({ useProfiles }));
vi.mock('@/lib/currency/useDisplayConversion', () => ({ useDisplayConversion }));

const { atom } = await import('nanostores');
const $preferredCurrency = atom('USD');
const $rateCache = atom(new Map<string, { rates: Record<string, number>; timestamp: number }>());
vi.mock('@/stores/preferences', () => ({ $preferredCurrency, $rateCache }));

// The Recharts chunk loads on a later tick; the panels' tables and text are what this file asserts.
vi.mock('@/components/features/insights/InsightsBarChart.lazy', () => ({
  default: ({ ariaLabel }: { ariaLabel: string }) => (
    <div data-testid="bar-chart" aria-label={ariaLabel} />
  ),
}));

const { default: InsightsIsland } = await import('./InsightsIsland');

const USER: AuthUser = {
  uid: 'u1',
  email: 'ana@example.com',
  displayName: 'Ana',
  photoURL: null,
  emailVerified: true,
};
const NOW = new Date(2026, 10, 15, 12); // 15 Nov 2026

function expense(over: Partial<Expense> & { id: string }): Expense {
  return {
    groupId: null,
    description: 'x',
    amount: 100,
    currency: 'USD',
    paidBy: 'u1',
    splitType: 'equal',
    splits: [
      { userId: 'u1', amount: 50 },
      { userId: 'u2', amount: 50 },
    ],
    date: '2026-11-10',
    memberIds: ['u1', 'u2'],
    createdBy: 'u1',
    createdAt: '2026-11-10T00:00:00Z',
    ...over,
  } as Expense;
}

const EXPENSES: Expense[] = [
  expense({ id: 'e1', description: 'Rent', category: 'Housing', groupId: 'g1' }),
  expense({
    id: 'e2',
    description: 'Cab',
    amount: 60,
    category: 'Transport',
    groupId: 'g1',
    paidBy: 'u2',
    date: '2026-11-12',
    splits: [
      { userId: 'u1', amount: 20 },
      { userId: 'u2', amount: 40 },
    ],
  }),
  expense({
    id: 'e3',
    description: 'Old rent',
    amount: 200,
    category: 'Housing',
    groupId: 'g2',
    date: '2026-10-20',
  }),
  expense({
    id: 'e4',
    description: 'Hotel in Lisbon',
    amount: 80,
    currency: 'EUR',
    date: '2026-11-05',
  }),
  expense({
    id: 'e5',
    description: 'Boat day',
    amount: 90,
    category: 'Fun',
    eventId: 'ev1',
    date: '2026-11-08',
    paidBy: 'u2',
    splits: [
      { userId: 'u1', amount: 30 },
      { userId: 'u2', amount: 30 },
      { userId: 'u3', amount: 30 },
    ],
  }),
];
const EVENTS = [
  {
    id: 'ev1',
    name: 'Lisbon trip',
    startDate: '2026-11-07',
    endDate: '2026-11-09',
    memberIds: ['u1', 'u2', 'u3'],
    kind: 'trip',
    createdBy: 'u1',
    createdAt: '2026-11-01T00:00:00Z',
  } as Event,
];
const GROUPS = [
  { id: 'g1', name: 'Household', memberIds: ['u1', 'u2'] } as ExpenseGroup,
  { id: 'g2', name: 'Climbing club', memberIds: ['u1', 'u2'] } as ExpenseGroup,
];

// EUR has no rate and is listed, never summed at 1:1 (ADR 0021).
const convert = (amount: number) => amount;

function query(data: unknown, extra: Record<string, unknown> = {}) {
  return { data, isError: false, isStale: false, isRetrying: false, refetch: vi.fn(), ...extra };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  $user.set(USER);
  $profile.set(null);
  $authReady.set(true);
  $preferredCurrency.set('USD');
  $rateCache.set(new Map());
  useExpenses.mockReturnValue(query(EXPENSES));
  useEvents.mockReturnValue(query(EVENTS));
  useGroups.mockReturnValue(query(GROUPS));
  useProfiles.mockReturnValue({
    data: [
      { id: 'u1', name: 'Ana', avatarUrl: null },
      { id: 'u2', name: 'Beto', avatarUrl: null },
    ],
    isError: false,
  });
  useDisplayConversion.mockReturnValue({
    convert,
    ready: true,
    approximate: false,
    unavailable: ['EUR'],
    rates: {},
    refresh: vi.fn(),
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  $user.set(null);
  $authReady.set(false);
});

const cellsOf = (row: HTMLElement) =>
  Array.from(row.querySelectorAll('th[scope="row"], td')).map((c) => c.textContent);
const money = (n: number) => formatCurrency(n, 'USD');
const noRate = (amount: number, currency: string) => (currency === 'EUR' ? null : amount);

describe('InsightsIsland: headline', () => {
  it('has one h1 and, once data loads, the headline with F9a numbers on the fixtures', async () => {
    render(<InsightsIsland />);
    expect(screen.getByRole('heading', { level: 1, name: 'Insights' })).toBeInTheDocument();

    const expected = summarizeInsights({
      expenses: EXPENSES,
      events: EVENTS,
      uid: 'u1',
      convert: noRate,
      period: 'this-month',
      scope: { kind: 'all' },
      measure: 'share',
      now: NOW,
    });
    expect(expected.myShare).toBe(100);
    expect(expected.totalSpent).toBe(250);
    expect(
      await screen.findByText(
        `My share: ${money(expected.myShare)} · Total spent in these groups: ${money(expected.totalSpent)}`,
      ),
    ).toBeInTheDocument();
  });

  it('defines My share on screen and says whose rows these are', async () => {
    render(<InsightsIsland />);
    expect(await screen.findByText(/expenses shared with you/i)).toBeInTheDocument();
    expect(screen.getByText(/settlements are not spending/i)).toBeInTheDocument();
  });

  it('shows a skeleton, not zeros, while the data loads', () => {
    useExpenses.mockReturnValue(query(undefined));
    const { container } = render(<InsightsIsland />);
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(screen.queryByText(/my share:/i)).not.toBeInTheDocument();
  });

  it('shows an error state with Retry when a query fails', async () => {
    const refetch = vi.fn();
    useExpenses.mockReturnValue(query(undefined, { isError: true, refetch }));
    render(<InsightsIsland />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/something went wrong/i);
    await userEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(refetch).toHaveBeenCalled();
  });
});

describe('InsightsIsland: pickers and measure', () => {
  it('changes the period', async () => {
    render(<InsightsIsland />);
    await screen.findByText(/my share:/i);
    await userEvent.selectOptions(screen.getByLabelText('Period'), 'Last month');
    // 15 Nov 2026: last month is October, which holds only the 200 expense (split 50/50).
    expect(
      await screen.findByText(
        `My share: ${money(50)} · Total spent in these groups: ${money(200)}`,
      ),
    ).toBeInTheDocument();
  });

  it('changes the scope to a group', async () => {
    render(<InsightsIsland />);
    await screen.findByText(/my share:/i);
    await userEvent.selectOptions(screen.getByLabelText('Scope'), 'Household');
    expect(
      await screen.findByText(
        `My share: ${money(70)} · Total spent in these groups: ${money(160)}`,
      ),
    ).toBeInTheDocument();
  });

  it('offers All, every group and every event as scopes', async () => {
    render(<InsightsIsland />);
    await screen.findByText(/my share:/i);
    const scope = screen.getByLabelText('Scope');
    expect(
      within(scope)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['All groups and events', 'Household', 'Climbing club', 'Lisbon trip']);
  });

  it('offers the four periods', async () => {
    render(<InsightsIsland />);
    await screen.findByText(/my share:/i);
    expect(
      within(screen.getByLabelText('Period'))
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['This month', 'Last month', 'Last 3 months', 'This year']);
  });

  it('defaults to My share and switches to Total spent', async () => {
    render(<InsightsIsland />);
    await screen.findByText(/my share:/i);
    const share = screen.getByRole('button', { name: 'My share' });
    const total = screen.getByRole('button', { name: 'Total spent' });
    expect(share).toHaveAttribute('aria-pressed', 'true');
    expect(total).toHaveAttribute('aria-pressed', 'false');

    await userEvent.click(total);
    expect(screen.getByRole('button', { name: 'Total spent' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // The category table now carries whole amounts: Housing 100, not the 50 share.
    await userEvent.click(screen.getAllByRole('button', { name: 'Show as table' })[0]!);
    expect(screen.getByRole('cell', { name: money(100) })).toBeInTheDocument();
  });

  it('announces the new headline once, politely', async () => {
    render(<InsightsIsland />);
    await screen.findByText(/my share:/i);
    const live = screen.getByRole('status');
    expect(live).toHaveAttribute('aria-live', 'polite');
    expect(live).toHaveTextContent(/my share:/i);
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });
});

describe('InsightsIsland: charts and tables', () => {
  it('category table carries the same numbers as F9a for the chart data', async () => {
    render(<InsightsIsland />);
    await screen.findByText(/my share:/i);
    const expected = summarizeInsights({
      expenses: EXPENSES,
      events: EVENTS,
      uid: 'u1',
      convert: noRate,
      period: 'this-month',
      scope: { kind: 'all' },
      measure: 'share',
      now: NOW,
    }).categories;

    const panel = screen.getByRole('heading', { name: 'By category' }).closest('section')!;
    await userEvent.click(within(panel).getByRole('button', { name: 'Show as table' }));
    const table = within(panel).getByRole('table');
    const rows = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((r) => cellsOf(r));
    expect(rows).toEqual(
      expected.map((c) => [c.category, money(c.total), `${Math.round(c.percentage)}%`]),
    );
  });

  it('monthly trend is a chart with a table of twelve months', async () => {
    render(<InsightsIsland />);
    await screen.findByText(/my share:/i);
    const panel = (await screen.findByRole('heading', { name: 'Monthly trend' })).closest(
      'section',
    )!;
    expect(await within(panel).findByTestId('bar-chart')).toBeInTheDocument();
    await userEvent.click(within(panel).getByRole('button', { name: 'Show as table' }));
    const body = within(within(panel).getByRole('table')).getAllByRole('row').slice(1);
    expect(body).toHaveLength(12);
    expect(within(body[11]!).getByText('Nov 2026')).toBeInTheDocument();
    expect(within(body[11]!).getByText(money(100))).toBeInTheDocument();
  });

  it('shows the trip view (per day and per person per day) for an event scope only', async () => {
    render(<InsightsIsland />);
    await screen.findByText(/my share:/i);
    expect(screen.queryByRole('heading', { name: /per day/i })).not.toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText('Scope'), 'Lisbon trip');
    const panel = (await screen.findByRole('heading', { name: /spend per day/i })).closest(
      'section',
    )!;
    expect(within(panel).getByText(/per person per day/i)).toHaveTextContent(money(10));
    await userEvent.click(within(panel).getByRole('button', { name: 'Show as table' }));
    const rows = within(within(panel).getByRole('table')).getAllByRole('row').slice(1);
    expect(rows.map((r) => cellsOf(r))).toEqual([
      [formatDate('2026-11-07'), money(0), money(0)],
      [formatDate('2026-11-08'), money(90), money(30)],
      [formatDate('2026-11-09'), money(0), money(0)],
    ]);
  });

  it('shows Paid by only for a group or event scope with the Total measure', async () => {
    render(<InsightsIsland />);
    await screen.findByText(/my share:/i);
    expect(screen.queryByRole('heading', { name: 'Paid by' })).not.toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText('Scope'), 'Household');
    expect(screen.queryByRole('heading', { name: 'Paid by' })).not.toBeInTheDocument(); // My share measure

    await userEvent.click(screen.getByRole('button', { name: 'Total spent' }));
    const panel = screen.getByRole('heading', { name: 'Paid by' }).closest('section')!;
    expect(within(panel).getByText('Ana')).toBeInTheDocument();
    expect(within(panel).getByText(money(100))).toBeInTheDocument();
    expect(within(panel).getByText('Beto')).toBeInTheDocument();
    expect(within(panel).getByText(money(60))).toBeInTheDocument();
  });

  it('keeps every table in a labelled, focusable scroll region so 375px never overflows', async () => {
    render(<InsightsIsland />);
    await screen.findByText(/my share:/i);
    for (const toggle of screen.getAllByRole('button', { name: 'Show as table' })) {
      await userEvent.click(toggle);
    }
    const regions = screen.getAllByRole('region', { name: /table$/i });
    expect(regions.length).toBeGreaterThanOrEqual(2);
    for (const region of regions) {
      expect(region).toHaveAttribute('tabindex', '0');
      expect(region).toHaveAccessibleName();
    }
    for (const table of screen.getAllByRole('table')) {
      expect(table.querySelector('caption')).not.toBeNull();
    }
  });
});

describe('InsightsIsland: conversion honesty', () => {
  it('lists the expenses with a missing rate instead of guessing them', async () => {
    render(<InsightsIsland />);
    await screen.findByText(/my share:/i);
    const note = screen.getByText(/without an exchange rate/i).closest('div')!;
    expect(note).toHaveTextContent(/1 expense without an exchange rate/i);
    expect(within(note).getByText(/Hotel in Lisbon/)).toBeInTheDocument();
    expect(within(note).getByText(/EUR 80\.00/)).toBeInTheDocument();
    // Not summed at 1:1: the headline excludes the 80.
    expect(screen.getByText(/Total spent in these groups: \$250\.00/)).toBeInTheDocument();
  });

  it("lists a zero-decimal currency's amount without decimals (JPY 5000, never JPY 5000.00)", async () => {
    useExpenses.mockReturnValue(
      query([
        ...EXPENSES,
        expense({ id: 'e9', description: 'Ramen', amount: 5000, currency: 'JPY' }),
      ]),
    );
    useDisplayConversion.mockReturnValue({
      convert,
      ready: true,
      approximate: false,
      unavailable: ['EUR', 'JPY'],
      rates: {},
      refresh: vi.fn(),
    });
    render(<InsightsIsland />);
    await screen.findByText(/my share:/i);
    const note = screen.getByText(/without an exchange rate/i).closest('div')!;
    expect(within(note).getByText(/Ramen \(JPY 5000\)/)).toBeInTheDocument();
    expect(within(note).getByText(/EUR 80\.00/)).toBeInTheDocument();
  });

  it('shows no missing-rate note when every expense converts', async () => {
    useDisplayConversion.mockReturnValue({
      convert,
      ready: true,
      approximate: false,
      unavailable: [],
      rates: {},
      refresh: vi.fn(),
    });
    render(<InsightsIsland />);
    await screen.findByText(/my share:/i);
    expect(screen.queryByText(/without an exchange rate/i)).not.toBeInTheDocument();
  });

  it('captions the conversion with the "as of" date of the cached rates', async () => {
    $rateCache.set(
      new Map([['EUR', { rates: { USD: 1.1 }, timestamp: new Date(2026, 10, 14, 9).getTime() }]]),
    );
    render(<InsightsIsland />);
    expect(
      await screen.findByText(/converted to USD at rates as of Nov 14, 2026/i),
    ).toBeInTheDocument();
  });

  it('renders from the cache when offline or stale, saying so, with the "as of" date', async () => {
    $rateCache.set(
      new Map([['EUR', { rates: { USD: 1.1 }, timestamp: new Date(2026, 10, 14, 9).getTime() }]]),
    );
    useExpenses.mockReturnValue(query(EXPENSES, { isStale: true }));
    render(<InsightsIsland />);
    expect(await screen.findByText(/showing saved data/i)).toBeInTheDocument();
    expect(screen.getByText(/as of Nov 14, 2026/i)).toBeInTheDocument();
    expect(screen.getByText(/my share:/i)).toBeInTheDocument();
  });

  it('never offers a write control: it only reads', async () => {
    render(<InsightsIsland />);
    await screen.findByText(/my share:/i);
    expect(screen.queryByRole('button', { name: /add|save|delete|settle|record/i })).toBeNull();
  });
});

describe('InsightsIsland: neutral, no member comparison', () => {
  it('uses no judgement words, no red or green, and no per-member consumption', async () => {
    const { container } = render(<InsightsIsland />);
    await screen.findByText(/my share:/i);
    await userEvent.selectOptions(screen.getByLabelText('Scope'), 'Household');
    await userEvent.click(screen.getByRole('button', { name: 'Total spent' }));
    for (const toggle of screen.getAllByRole('button', { name: 'Show as table' })) {
      await userEvent.click(toggle);
    }
    const text = container.textContent ?? '';
    expect(text).not.toMatch(
      /overspen|leaderboard|ranking|most expensive|more than you|consumption|great job|too much/i,
    );
    expect(
      container.querySelector(
        '[class*="text-green"], [class*="text-red"], [class*="text-destructive"], [class*="bg-green"], [class*="bg-red"]',
      ),
    ).toBeNull();
  });

  it("shows other members only as payers of the group's expenses, never their shares", async () => {
    render(<InsightsIsland />);
    await screen.findByText(/my share:/i);
    await userEvent.selectOptions(screen.getByLabelText('Scope'), 'Household');
    await userEvent.click(screen.getByRole('button', { name: 'Total spent' }));
    // Beto's share of the household is 40 + 50 = 90; it must appear nowhere.
    expect(screen.getAllByText('Beto')).toHaveLength(1);
    expect(screen.queryByText(money(90))).not.toBeInTheDocument();
  });
});

describe('InsightsIsland: access', () => {
  it('filters on the same rows the F9a selectors saw (the period helper is the single source)', () => {
    expect(
      filterExpenses(EXPENSES, { kind: 'all' }, periodRange('this-month', NOW)).map((e) => e.id),
    ).toEqual(['e1', 'e2', 'e4', 'e5']);
  });

  it('labels both pickers and groups the measure toggle', async () => {
    render(<InsightsIsland />);
    await screen.findByText(/my share:/i);
    expect(screen.getByLabelText('Period').tagName).toBe('SELECT');
    expect(screen.getByLabelText('Scope').tagName).toBe('SELECT');
    expect(screen.getByRole('group', { name: 'Measure' })).toBeInTheDocument();
  });
});
