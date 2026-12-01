// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AuthUser } from '@cyber-eco/types';
import type { Event } from '@/schemas/event';
import type { Expense } from '@/schemas/expense';
import type { Settlement } from '@/schemas/settlement';
import { $authReady, $profile, $user } from '@/stores/session';
import { restoreOnLine, setOnLine } from '@/tests/offline-helpers';

/**
 * `SettlementsIsland` share entry points (F1b, spec §3.1, §9 items 1, 2, 7). Behavior contracts:
 *   1. The header "Share summary" opens a preview whose suggested payments are the rows on screen.
 *   2. "Remind <name> about <amount>" appears only on rows where the viewer is the CREDITOR,
 *      "Share what I owe" only where the viewer is the DEBTOR; a row between two other people
 *      (event scope) offers neither.
 *   3. Sharing is a read: it stays available offline, and it never writes.
 */
vi.mock('./AuthIsland', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('./AuthGate', () => ({
  default: function AuthGateStub({ children }: { children: React.ReactNode }) {
    const [client] = React.useState(() => new QueryClient());
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  },
}));

const {
  useExpenses,
  useEventExpenses,
  useSettlements,
  useEventSettlements,
  useEvent,
  useEvents,
  useFriends,
  useProfiles,
  useDisplayConversion,
} = vi.hoisted(() => ({
  useExpenses: vi.fn(),
  useEventExpenses: vi.fn(),
  useSettlements: vi.fn(),
  useEventSettlements: vi.fn(),
  useEvent: vi.fn(),
  useEvents: vi.fn(),
  useFriends: vi.fn(),
  useProfiles: vi.fn(),
  useDisplayConversion: vi.fn(),
}));
vi.mock('@/lib/data/hooks/useExpenses', () => ({ useExpenses, useEventExpenses }));
vi.mock('@/lib/data/hooks/useSettlements', () => ({ useSettlements, useEventSettlements }));
vi.mock('@/lib/data/hooks/useEvent', () => ({ useEvent }));
vi.mock('@/lib/data/hooks/useEvents', () => ({ useEvents }));
vi.mock('@/lib/data/hooks/useFriends', () => ({ useFriends }));
vi.mock('@/lib/data/hooks/useProfiles', () => ({ useProfiles }));
vi.mock('@/lib/currency/useDisplayConversion', () => ({ useDisplayConversion }));

const { settle, remove } = vi.hoisted(() => ({ settle: vi.fn(), remove: vi.fn() }));
vi.mock('@/lib/data/repos/settlements', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/data/repos/settlements')>()),
  settle,
  remove,
}));

const { notifySuccess, notifyError } = vi.hoisted(() => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
}));
vi.mock('@/stores/notifications', () => ({ notifySuccess, notifyError }));

const { atom } = await import('nanostores');
const $preferredCurrency = atom('USD');
vi.mock('@/stores/preferences', () => ({ $preferredCurrency }));

vi.mock('@/components/features/currency/CurrencySelector', () => ({
  useWarmCurrencyCombobox: () => {},
  CurrencySelector: ({ value, label, id }: { value: string; label?: string; id?: string }) => (
    <div>
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={() => {}}>
        <option>{value}</option>
      </select>
    </div>
  ),
}));

const { default: SettlementsIsland } = await import('./SettlementsIsland');

beforeAll(async () => {
  await import('@/components/features/settlements/ShareSummaryDialogImpl');
}, 60_000);

const NOW = '2026-09-28T00:00:00.000Z';
const user = (uid: string, name: string): AuthUser => ({
  uid,
  email: `${uid}@example.com`,
  displayName: name,
  photoURL: null,
  emailVerified: true,
});

const EVENT: Event = {
  id: 'ev1',
  name: 'Oaxaca trip',
  memberIds: ['u1', 'u2', 'u3', 'u4'],
  kind: 'event',
  createdBy: 'u1',
  createdAt: NOW,
};

function expense(
  id: string,
  paidBy: string,
  amount: number,
  splits: { userId: string; amount: number }[],
): Expense {
  return {
    id,
    groupId: null,
    description: `Expense ${id}`,
    amount,
    currency: 'USD',
    paidBy,
    splitType: 'equal',
    splits,
    date: '2026-09-01',
    memberIds: splits.map((s) => s.userId),
    createdBy: paidBy,
    createdAt: NOW,
    settledAt: null,
    eventId: 'ev1',
  };
}

// Event scope: Beto owes Ana 30 (Ana is the creditor); Dan owes Caro 50 (a row between two OTHER people).
const EVENT_EXPENSES: Expense[] = [
  expense('y1', 'u3', 100, [
    { userId: 'u3', amount: 50 },
    { userId: 'u4', amount: 50 },
  ]),
  expense('y2', 'u1', 60, [
    { userId: 'u1', amount: 30 },
    { userId: 'u2', amount: 30 },
  ]),
];

const PROFILES = [
  { id: 'u1', name: 'Ana', avatarUrl: null },
  { id: 'u2', name: 'Beto', avatarUrl: null },
  { id: 'u3', name: 'Caro', avatarUrl: null },
  { id: 'u4', name: 'Dan', avatarUrl: null },
];

const live = <T,>(data: T[] | undefined) => ({
  data,
  isError: false,
  isRetrying: false,
  refetch: vi.fn(),
  dataUpdatedAt: Date.now(),
});

function signInAs(uid: string, name: string) {
  $user.set(user(uid, name));
}

beforeEach(() => {
  window.history.replaceState({}, '', '/settlements?event=ev1');
  $profile.set(null);
  $authReady.set(true);
  useExpenses.mockReturnValue(live<Expense>(undefined));
  useSettlements.mockReturnValue(live<Settlement>(undefined));
  useEvent.mockReturnValue({ data: EVENT, isError: false, isLoading: false, refetch: vi.fn() });
  useEventExpenses.mockReturnValue(live(EVENT_EXPENSES));
  useEventSettlements.mockReturnValue(live<Settlement>([]));
  useEvents.mockReturnValue(live<Event>([]));
  useFriends.mockReturnValue(live<never>([]));
  useProfiles.mockReturnValue({
    data: PROFILES,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  });
  useDisplayConversion.mockReturnValue({
    convert: (amount: number) => amount,
    ready: true,
    approximate: false,
    unavailable: [],
    rates: {},
    refresh: vi.fn(),
  });
});

afterEach(() => {
  vi.clearAllMocks();
  $user.set(null);
  $authReady.set(false);
  localStorage.clear();
  restoreOnLine();
});

describe('SettlementsIsland — share entry points', () => {
  it('offers "Remind" only on the row where the viewer is the creditor, with the context in its name', async () => {
    signInAs('u1', 'Ana');
    render(<SettlementsIsland />);
    expect(
      await screen.findByRole('button', { name: 'Remind Beto about 30.00 USD' }),
    ).toBeInTheDocument();
    // The row between two other people offers nothing.
    expect(screen.queryByRole('button', { name: /Remind Dan/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Share what I owe/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Remind / })).toHaveLength(1);
  });

  it('offers "Share what I owe" only on the row where the viewer is the debtor', async () => {
    signInAs('u2', 'Beto');
    render(<SettlementsIsland />);
    expect(
      await screen.findByRole('button', { name: 'Share what I owe Ana: 30.00 USD' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Remind / })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Share what I owe/ })).toHaveLength(1);
  });

  it('offers neither per-row control to a member who is on neither side of any row (but the summary)', async () => {
    useEventExpenses.mockReturnValue(
      live([
        expense('z1', 'u3', 100, [
          { userId: 'u3', amount: 50 },
          { userId: 'u4', amount: 50 },
        ]),
      ]),
    );
    signInAs('u1', 'Ana');
    render(<SettlementsIsland />);
    expect(await screen.findByRole('button', { name: 'Share summary' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Remind / })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Share what I owe/ })).not.toBeInTheDocument();
  });

  it('the header summary previews the same payments the rows show', async () => {
    signInAs('u3', 'Caro');
    const view = userEvent.setup();
    render(<SettlementsIsland />);
    const list = await screen.findByRole('list', { name: 'Suggested payments' });
    const rowTexts = within(list)
      .getAllByRole('listitem')
      .map((li) => li.textContent ?? '');
    expect(rowTexts.join(' ')).toContain('USD 30.00');
    expect(rowTexts.join(' ')).toContain('USD 50.00');

    await view.click(screen.getByRole('button', { name: 'Share summary' }));
    const preview = await screen.findByRole('region', { name: 'Message preview' });
    expect(preview.textContent).toContain('Oaxaca trip, settling up');
    expect(preview.textContent).toContain('Beto → Ana: 30.00 USD');
    expect(preview.textContent).toContain('Dan → Caro: 50.00 USD');
  });

  it('stays available offline and never writes', async () => {
    setOnLine(false);
    signInAs('u1', 'Ana');
    const view = userEvent.setup();
    render(<SettlementsIsland />);
    const share = await screen.findByRole('button', { name: 'Share summary' });
    expect(share).not.toHaveAttribute('aria-disabled');
    const remind = screen.getByRole('button', { name: 'Remind Beto about 30.00 USD' });
    expect(remind).not.toHaveAttribute('aria-disabled');
    await view.click(remind);
    const preview = await screen.findByRole('region', { name: 'Message preview' });
    expect(preview).toBeInTheDocument();
    expect(settle).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });
});
