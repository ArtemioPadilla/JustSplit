// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import type { Expense } from '@/schemas/expense';
import { $user } from '@/stores/session';

/**
 * The dashboard's "Recent activity" card (F6a): the latest 5 derived entries and a link to /activity. It owns its
 * reads (it loads as its own chunk so the `/` page budget does not move) and replaces nothing on the dashboard.
 */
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

const { default: RecentActivity } = await import('./RecentActivity.lazy');

const row = (n: number): Expense => ({
  id: `x${n}`,
  groupId: null,
  description: `Item ${n}`,
  amount: 10,
  currency: 'USD',
  paidBy: 'u2',
  splitType: 'equal',
  splits: [],
  date: '2026-11-10',
  memberIds: ['u1', 'u2'],
  createdBy: 'u2',
  createdAt: new Date(2026, 10, 10, 8 + n).toISOString(),
});

const q = (data: unknown) => ({ data, isError: false, isStale: false, dataUpdatedAt: 1 });

beforeEach(() => {
  $user.set({
    uid: 'u1',
    email: 'a@example.com',
    displayName: 'Ana',
    photoURL: null,
    emailVerified: true,
  });
  useExpenses.mockReturnValue(q([1, 2, 3, 4, 5, 6, 7].map(row)));
  useSettlements.mockReturnValue(q([]));
  useEvents.mockReturnValue(q([]));
  useGroups.mockReturnValue(q([]));
  useProfiles.mockReturnValue({ data: [{ id: 'u2', name: 'Beto', avatarUrl: null }] });
});

afterEach(() => {
  vi.clearAllMocks();
  $user.set(null);
});

describe('RecentActivity card', () => {
  it('lists only the latest 5 entries, newest first, and links to /activity', () => {
    render(<RecentActivity />);
    expect(screen.getByText('Recent activity')).toBeInTheDocument();
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(5);
    expect(within(items[0]).getByText('Beto added Item 7 · 10.00 USD')).toBeInTheDocument();
    expect(screen.queryByText(/Item 2 /)).toBeNull();
    expect(screen.getByRole('link', { name: /all activity/i })).toHaveAttribute(
      'href',
      expect.stringMatching(/\/activity\/?$/),
    );
  });

  it('says so, quietly, when there is nothing yet', () => {
    useExpenses.mockReturnValue(q([]));
    render(<RecentActivity />);
    expect(screen.getByText('No activity yet')).toBeInTheDocument();
  });

  it('renders nothing while loading or when a read failed (the dashboard has its own states)', () => {
    useExpenses.mockReturnValue({ ...q(undefined), isError: true });
    const { container } = render(<RecentActivity />);
    expect(container).toBeEmptyDOMElement();
  });
});
