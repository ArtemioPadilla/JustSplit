// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AuthUser } from '@cyber-eco/types';
import type { Event } from '@/schemas/event';
import type { Expense } from '@/schemas/expense';
import type { ExpenseGroup } from '@/schemas/group';
import type { Settlement } from '@/schemas/settlement';
import { $authReady, $profile, $user } from '@/stores/session';
import { formatActivityTime } from '@/domain/activity';
import { activitySeenKey, readActivityLastSeen } from '@/lib/activity-seen';
import { restoreOnLine, setOnLine } from '@/tests/offline-helpers';

/**
 * ActivityIsland (F6a) — the `/activity` route island. Auth components are pass-throughs (their suites cover
 * them); every data hook is mocked, so this file proves THIS island: the derived entries on screen, the filters
 * and scope, the "new since" marker, the single "Show N new updates" announcement, and the offline caption.
 */
vi.mock('./AuthIsland', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('./AuthGate', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const { useExpenses, useEvents, useGroups, useSettlements, useProfiles } = vi.hoisted(() => ({
  useExpenses: vi.fn(),
  useEvents: vi.fn(),
  useGroups: vi.fn(),
  useSettlements: vi.fn(),
  useProfiles: vi.fn(),
}));
vi.mock('@/lib/data/hooks/useExpenses', () => ({ useExpenses }));
vi.mock('@/lib/data/hooks/useEvents', () => ({ useEvents }));
vi.mock('@/lib/data/hooks/useGroups', () => ({ useGroups }));
vi.mock('@/lib/data/hooks/useSettlements', () => ({ useSettlements }));
vi.mock('@/lib/data/hooks/useProfiles', () => ({ useProfiles }));

const { default: ActivityIsland } = await import('./ActivityIsland');

const USER: AuthUser = {
  uid: 'u1',
  email: 'ana@example.com',
  displayName: 'Ana',
  photoURL: null,
  emailVerified: true,
};
const NOW = new Date(2026, 10, 15, 18, 0); // 15 Nov 2026, 18:00 local
const local = (month: number, day: number, hour = 12, minute = 0) =>
  new Date(2026, month - 1, day, hour, minute).toISOString();

function expense(over: Partial<Expense> & { id: string }): Expense {
  return {
    groupId: null,
    description: 'Taxi',
    amount: 24,
    currency: 'EUR',
    paidBy: 'u2',
    splitType: 'equal',
    splits: [],
    date: '2026-11-15',
    memberIds: ['u1', 'u2'],
    createdBy: 'u2',
    createdAt: local(11, 15, 14, 2),
    ...over,
  };
}

const EXPENSES: Expense[] = [
  expense({ id: 'x1', description: 'Taxi', eventId: 'ev1' }),
  expense({
    id: 'x2',
    description: 'Dinner',
    amount: 90,
    createdAt: local(11, 14, 20, 0),
    updatedAt: local(11, 15, 13, 40),
  }),
  expense({
    id: 'x3',
    description: 'Ramen',
    amount: 1500,
    currency: 'JPY',
    createdAt: local(11, 12, 9, 0),
    groupId: 'g1',
  }),
];
const SETTLEMENTS: Settlement[] = [
  {
    id: 's1',
    groupId: null,
    fromUserId: 'u3',
    toUserId: 'u1',
    amount: 47.25,
    currency: 'EUR',
    date: '2026-11-15',
    memberIds: ['u1', 'u3'],
    createdBy: 'u3',
    createdAt: local(11, 15, 9, 15),
  },
];
const EVENTS = [
  {
    id: 'ev1',
    name: 'Lisbon trip',
    memberIds: ['u1', 'u2'],
    kind: 'event',
    createdBy: 'u1',
    createdAt: local(11, 1, 8, 0),
  } as Event,
];
const GROUPS = [
  {
    id: 'g1',
    name: 'Home',
    memberIds: ['u1', 'u2'],
    createdBy: 'u1',
    createdAt: local(11, 1, 7, 0),
  },
] as unknown as ExpenseGroup[];

function query(data: unknown, extra: Record<string, unknown> = {}) {
  return {
    data,
    isError: false,
    isStale: false,
    isRetrying: false,
    dataUpdatedAt: NOW.getTime(),
    refetch: vi.fn(),
    ...extra,
  };
}

function mockData(over: { expenses?: Expense[]; updatedAt?: number } = {}) {
  const extra = { dataUpdatedAt: over.updatedAt ?? NOW.getTime() };
  useExpenses.mockReturnValue(query(over.expenses ?? EXPENSES, extra));
  useSettlements.mockReturnValue(query(SETTLEMENTS, extra));
  useEvents.mockReturnValue(query(EVENTS, extra));
  useGroups.mockReturnValue(query(GROUPS, extra));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  localStorage.clear();
  $user.set(USER);
  $profile.set(null);
  $authReady.set(true);
  mockData();
  useProfiles.mockReturnValue({
    data: [
      { id: 'u1', name: 'Ana', avatarUrl: null },
      { id: 'u2', name: 'Beto', avatarUrl: null },
      { id: 'u3', name: 'Dani', avatarUrl: null },
    ],
    isError: false,
  });
});

afterEach(() => {
  restoreOnLine();
  vi.useRealTimers();
  vi.clearAllMocks();
  $user.set(null);
  $authReady.set(false);
});

describe('ActivityIsland: the feed', () => {
  it('has one h1, day h2 headings, one <ol> per day and one sentence per entry with a <time datetime>', () => {
    render(<ActivityIsland />);
    expect(screen.getByRole('heading', { level: 1, name: 'Activity' })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Today',
      'Yesterday',
      'Nov 12, 2026',
      'Nov 1, 2026',
    ]);
    expect(screen.getAllByRole('list')).toHaveLength(4);

    const today = screen.getAllByRole('list')[0];
    expect(
      within(today).getByText('Beto added Taxi · 24.00 EUR · Lisbon trip'),
    ).toBeInTheDocument();
    expect(within(today).getByText('Dinner was edited · 90.00 EUR')).toBeInTheDocument();
    expect(
      within(today).getByText('Dani recorded a payment · Dani → you · 47.25 EUR'),
    ).toBeInTheDocument();

    const time = within(today).getAllByText(formatActivityTime(local(11, 15, 14, 2)))[0];
    expect(time.tagName).toBe('TIME');
    expect(time).toHaveAttribute('datetime', local(11, 15, 14, 2));
  });

  it('shows money at the currency decimals (JPY has none)', () => {
    render(<ActivityIsland />);
    expect(screen.getByText('Beto added Ramen · 1500 JPY · Home')).toBeInTheDocument();
  });

  it('names nobody on an edit and never shows a delete', () => {
    render(<ActivityIsland />);
    expect(screen.queryByText(/edited Dinner|Beto edited/)).toBeNull();
    expect(screen.queryByText(/removed|deleted/i)).toBeNull();
  });

  it('renders an unknown uid as "Someone"', () => {
    useProfiles.mockReturnValue({ data: [], isError: false });
    render(<ActivityIsland />);
    expect(screen.getByText(/^Someone added Taxi/)).toBeInTheDocument();
  });

  it('says there is nothing yet when there are no rows', () => {
    useExpenses.mockReturnValue(query([]));
    useSettlements.mockReturnValue(query([]));
    useEvents.mockReturnValue(query([]));
    useGroups.mockReturnValue(query([]));
    render(<ActivityIsland />);
    expect(screen.getByText('No activity yet')).toBeInTheDocument();
  });
});

describe('ActivityIsland: filters, scope and the count', () => {
  it('labels the filters as a radio group and announces the result count once, politely', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<ActivityIsland />);
    const group = screen.getByRole('radiogroup', { name: 'Show' });
    expect(
      within(group)
        .getAllByRole('radio')
        .map((r) => r.getAttribute('value')),
    ).toEqual(['all', 'groups', 'events', 'payments']);
    expect(within(group).getByRole('radio', { name: 'All' })).toBeChecked();

    const count = screen.getByText('7 updates');
    expect(count).toHaveAttribute('role', 'status');
    expect(count).toHaveAttribute('aria-live', 'polite');

    await user.click(within(group).getByRole('radio', { name: 'Payments' }));
    expect(screen.getByText('1 update')).toBeInTheDocument();
    expect(screen.queryByText(/Beto added Taxi/)).toBeNull();
    expect(screen.getByText(/recorded a payment/)).toBeInTheDocument();
  });

  it('narrows to a group or an event with the scope picker', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<ActivityIsland />);
    await user.selectOptions(screen.getByLabelText('Scope'), 'event:ev1');
    expect(screen.getByText(/Beto added Taxi/)).toBeInTheDocument();
    expect(screen.queryByText(/Ramen/)).toBeNull();
    expect(screen.getByText(/created the event Lisbon trip/)).toBeInTheDocument();
  });
});

describe('ActivityIsland: new since your last visit', () => {
  it('shows a visible "New" divider and a visually hidden "new" on each new entry', () => {
    // Last visit: 11:00 today. Taxi (14:02), Dinner edit (13:40) are newer; the payment at 09:15 is not.
    localStorage.setItem(activitySeenKey('u1'), local(11, 15, 11, 0));
    render(<ActivityIsland />);
    expect(screen.getByText('New')).toBeVisible();
    const taxi = screen.getByText(/Beto added Taxi/).closest('li')!;
    expect(within(taxi).getByText(/new/i)).toHaveClass('sr-only');
    const payment = screen.getByText(/recorded a payment/).closest('li')!;
    expect(within(payment).queryByText(/new/i)).toBeNull();
  });

  it('shows no marker on a first visit, then stores this visit (inside try/catch)', () => {
    expect(readActivityLastSeen('u1')).toBeNull();
    render(<ActivityIsland />);
    expect(screen.queryByText('New')).toBeNull();
    expect(readActivityLastSeen('u1')).not.toBeNull();
    expect(new Date(readActivityLastSeen('u1')!).getTime()).toBeGreaterThanOrEqual(NOW.getTime());
  });

  it('does not break when storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full');
    });
    render(<ActivityIsland />);
    expect(screen.getByRole('heading', { level: 1, name: 'Activity' })).toBeInTheDocument();
    vi.restoreAllMocks();
  });
});

describe('ActivityIsland: live updates', () => {
  const ARRIVED = expense({
    id: 'x9',
    description: 'Museum',
    createdAt: local(11, 15, 17, 30),
  });

  it('holds new rows behind ONE button and ONE polite announcement, then reveals them on request', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { rerender } = render(<ActivityIsland />);
    expect(screen.queryByRole('button', { name: /new update/ })).toBeNull();

    mockData({ expenses: [...EXPENSES, ARRIVED] });
    rerender(<ActivityIsland />);

    // The list did not move under the cursor.
    expect(screen.queryByText(/Museum/)).toBeNull();
    const button = screen.getByRole('button', { name: 'Show 1 new update' });
    const announcements = screen.getAllByText('New updates are available.');
    expect(announcements).toHaveLength(1);
    expect(announcements[0]).toHaveAttribute('aria-live', 'polite');
    // The button is not itself a live region: nothing is read twice.
    expect(button.closest('[aria-live]')).toBeNull();

    // A second arrival changes the button, never the announcement.
    mockData({
      expenses: [
        ...EXPENSES,
        ARRIVED,
        expense({ id: 'x10', description: 'Coffee', createdAt: local(11, 15, 17, 40) }),
      ],
    });
    rerender(<ActivityIsland />);
    expect(screen.getByRole('button', { name: 'Show 2 new updates' })).toBeInTheDocument();
    expect(screen.getAllByText('New updates are available.')).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'Show 2 new updates' }));
    expect(screen.getByText(/added Museum/)).toBeInTheDocument();
    expect(screen.getByText(/added Coffee/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /new update/ })).toBeNull();
    expect(screen.queryByText('New updates are available.')).toBeNull();
  });
});

describe('ActivityIsland: offline', () => {
  it('renders from the cache with an "as of <time>" caption and no write control', () => {
    const cachedAt = new Date(2026, 10, 15, 16, 45).getTime();
    mockData({ updatedAt: cachedAt });
    setOnLine(false);
    render(<ActivityIsland />);
    expect(
      screen.getByText(`Showing saved activity as of ${formatActivityTime(cachedAt)}.`),
    ).toBeInTheDocument();
    expect(screen.getByText(/Beto added Taxi/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /save|add|delete/i })).toBeNull();
  });

  it('has no caption while online', () => {
    render(<ActivityIsland />);
    expect(screen.queryByText(/Showing saved activity/)).toBeNull();
  });
});

describe('ActivityIsland: states', () => {
  it('shows a skeleton while the rows load', () => {
    useExpenses.mockReturnValue(query(undefined));
    const { container } = render(<ActivityIsland />);
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
  });

  it('offers Retry when a read fails with nothing cached', () => {
    useExpenses.mockReturnValue(query(undefined, { isError: true }));
    render(<ActivityIsland />);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});

describe('the activity island stays a pure read', () => {
  const island = readFileSync(resolve(__dirname, 'ActivityIsland.tsx'), 'utf8');

  it('does not read Supabase directly and does not write', () => {
    expect(island).not.toMatch(/@supabase\/supabase-js/);
    expect(island).not.toMatch(/lib\/data\/repos|useUpdate|useCreate|useDelete|useSettleUp/);
    expect(island).not.toMatch(/React\.createContext|createContext\(/);
  });
});
