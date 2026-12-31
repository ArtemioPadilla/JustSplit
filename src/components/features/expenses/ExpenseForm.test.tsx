// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// `location.assign` is non-configurable on jsdom's real Location object, but
// `location` itself as a property of `window` is (same precedent as
// `ExpenseListIsland.test.tsx`'s redirect test) — `stubLocationAssign()`
// snapshots the REAL location (so `window.history.replaceState` calls made
// BEFORE stubbing are preserved) and must be restored before the next
// test's own `history.replaceState` calls, or every later test silently
// stops seeing URL changes.
// Every stub is also restored in `afterEach`, so a test that fails before its own
// `restore()` call cannot break the tests after it.
const pendingLocationRestores: Array<() => void> = [];
function stubLocationAssign() {
  const real = window.location;
  const assign = vi.fn();
  Object.defineProperty(window, 'location', { configurable: true, value: { ...real, assign } });
  const restore = () =>
    Object.defineProperty(window, 'location', { configurable: true, value: real });
  pendingLocationRestores.push(restore);
  return { assign, restore };
}
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AuthUser } from '@cyber-eco/types';
import type { Expense } from '@/schemas/expense';
import { $authReady, $profile, $user } from '@/stores/session';
import { OfflineWriteError } from '@/lib/offline-write';
import {
  OFFLINE_SENTENCE,
  expectBlocked,
  expectWritable,
  restoreOnLine,
  setOnLine,
} from '@/tests/offline-helpers';

/**
 * Plan B10 (risk:high). Covers: field validation, the splitter's sum gate
 * blocking submit, query-param defaults (`?group=`, plus an unresolved id
 * falling back with a notice), the create write ordering (generateId once,
 * `createWithReceipts` called with it, honest partial-failure toast, a
 * generic failure leaving the form's values intact), and edit mode's
 * partial patch never touching `settledAt`. Plan B2d (ADR 0013): `?event=`
 * offers every event member and writes `eventId`, and an edit no longer needs
 * friendship with everyone on the row (only ADDED members are checked). Not-found for an unknown edit id
 * is `ExpenseEditView`'s own responsibility (`AppRouterIsland`'s route
 * view), not this shared form's.
 */
const { atom } = await import('nanostores');
const $preferredCurrency = atom('USD');
vi.mock('@/stores/preferences', () => ({ $preferredCurrency }));

const { notifySuccess, notifyError } = vi.hoisted(() => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
}));
vi.mock('@/stores/notifications', () => ({ notifySuccess, notifyError }));

const { generateId } = vi.hoisted(() => ({ generateId: vi.fn(() => 'new-id') }));
// Keep the real error classes (the form recognises them); only `generateId` is replaced.
vi.mock('@/lib/data/repos/expenses', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/data/repos/expenses')>()),
  generateId,
}));

const {
  useGroup,
  useEvent,
  useFriends,
  useProfiles,
  useCreateExpenseWithReceipts,
  useUpdateExpense,
  useAddReceipts,
  useRemoveReceipt,
} = vi.hoisted(() => ({
  useGroup: vi.fn(),
  useEvent: vi.fn(),
  useFriends: vi.fn(),
  useProfiles: vi.fn(),
  useCreateExpenseWithReceipts: vi.fn(),
  useUpdateExpense: vi.fn(),
  useAddReceipts: vi.fn(),
  useRemoveReceipt: vi.fn(),
}));
vi.mock('@/lib/data/hooks/useGroup', () => ({ useGroup }));
vi.mock('@/lib/data/hooks/useEvent', () => ({ useEvent }));
vi.mock('@/lib/data/hooks/useFriends', () => ({ useFriends }));
vi.mock('@/lib/data/hooks/useProfiles', () => ({ useProfiles }));
vi.mock('@/lib/data/hooks/useCreateExpenseWithReceipts', () => ({ useCreateExpenseWithReceipts }));
vi.mock('@/lib/data/hooks/useUpdateExpense', () => ({ useUpdateExpense }));
vi.mock('@/lib/data/hooks/useAddReceipts', () => ({ useAddReceipts }));
vi.mock('@/lib/data/hooks/useRemoveReceipt', () => ({ useRemoveReceipt }));

const { default: ExpenseForm } = await import('./ExpenseForm').then((m) => ({
  default: m.ExpenseForm,
}));

const USER: AuthUser = {
  uid: 'u1',
  email: 'ana@example.com',
  displayName: 'Ana',
  photoURL: null,
  emailVerified: true,
};
const NAMES: Record<string, string> = {
  u1: 'Ana',
  u2: 'Beto',
  u3: 'Caro',
  u4: 'Dana',
  g1: 'Group',
};

function profilesFor(ids: string[]) {
  return {
    data: ids.map((id) => ({ id, name: NAMES[id] ?? id, avatarUrl: null })),
    isError: false,
  };
}

let createMutateAsync: ReturnType<typeof vi.fn>;
let updateMutateAsync: ReturnType<typeof vi.fn>;
let addReceiptsMutateAsync: ReturnType<typeof vi.fn>;
let removeReceiptMutateAsync: ReturnType<typeof vi.fn>;

beforeEach(() => {
  $user.set(USER);
  $profile.set(null);
  $authReady.set(true);
  $preferredCurrency.set('USD');
  window.history.replaceState(null, '', '/expenses/new');

  useGroup.mockReturnValue({ data: undefined, isSuccess: false });
  useEvent.mockReturnValue({ data: undefined, isSuccess: false });
  useFriends.mockReturnValue({
    data: [{ users: ['u1', 'u2'], status: 'accepted', requestedBy: 'u1' }],
    isSuccess: true,
  });
  useProfiles.mockImplementation((ids: string[]) => profilesFor(ids));

  createMutateAsync = vi
    .fn()
    .mockResolvedValue({ expense: { id: 'new-id', groupId: null }, failedUploadCount: 0 });
  useCreateExpenseWithReceipts.mockReturnValue({
    mutateAsync: createMutateAsync,
    isPending: false,
  });

  updateMutateAsync = vi.fn().mockResolvedValue({ id: 'e1' });
  useUpdateExpense.mockReturnValue({ mutateAsync: updateMutateAsync, isPending: false });

  addReceiptsMutateAsync = vi
    .fn()
    .mockResolvedValue({ expense: { id: 'e1', images: [] }, failedUploadCount: 0 });
  useAddReceipts.mockReturnValue({ mutateAsync: addReceiptsMutateAsync, isPending: false });

  removeReceiptMutateAsync = vi.fn().mockResolvedValue({ id: 'e1', images: [] });
  useRemoveReceipt.mockReturnValue({ mutateAsync: removeReceiptMutateAsync, isPending: false });

  generateId.mockReturnValue('new-id');
});

afterEach(() => {
  for (const restore of pendingLocationRestores.splice(0)) restore();
  vi.clearAllMocks();
  window.history.replaceState(null, '', '/');
});

function makeExpense(overrides: Partial<Expense> = {}): Expense {
  return {
    id: 'e1',
    groupId: null,
    description: 'Tacos',
    amount: 100,
    currency: 'USD',
    paidBy: 'u1',
    splitType: 'equal',
    splits: [
      { userId: 'u1', amount: 50 },
      { userId: 'u2', amount: 50 },
    ],
    date: '2026-05-01',
    memberIds: ['u1', 'u2'],
    createdBy: 'u1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-02-01T00:00:00.000Z',
    settledAt: '2026-05-02T00:00:00.000Z',
    notes: '',
    images: [],
    ...overrides,
  };
}

describe('ExpenseForm — validation', () => {
  it('shows a required-field error and never calls the create mutation when description/amount are empty', async () => {
    const user = userEvent.setup();
    render(<ExpenseForm mode="create" />);
    await screen.findByRole('checkbox', { name: 'Ana' }); // wait for candidates to resolve

    await user.click(screen.getByRole('button', { name: /save expense/i }));

    expect(await screen.findByText(/description is required/i)).toBeInTheDocument();
    expect(createMutateAsync).not.toHaveBeenCalled();
  });
});

describe('ExpenseForm — splitter sum gate', () => {
  it('refuses to submit an exact split whose shares do not sum to the amount', async () => {
    const user = userEvent.setup();
    render(<ExpenseForm mode="create" />);
    await screen.findByRole('checkbox', { name: 'Ana' });

    await user.type(screen.getByLabelText(/description/i), 'Tacos');
    await user.type(screen.getByLabelText(/^amount/i), '100');
    await user.click(screen.getByRole('radio', { name: /exact amounts/i }));
    await user.type(screen.getByLabelText(/Ana.?s share/i), '40');
    await user.type(screen.getByLabelText(/Beto.?s share/i), '40');

    await user.click(screen.getByRole('button', { name: /save expense/i }));

    await waitFor(() =>
      expect(notifyError).toHaveBeenCalledWith(expect.stringMatching(/left to assign/i)),
    );
    expect(createMutateAsync).not.toHaveBeenCalled();
  });
});

describe('ExpenseForm — query-param defaults', () => {
  // B21h behaviour contract: the form says which group it is adding to.
  it('?group= names the group the expense is being added to', async () => {
    window.history.replaceState(null, '', '/expenses/new?group=g1');
    useGroup.mockReturnValue({
      data: {
        id: 'g1',
        memberIds: ['u1', 'u2'],
        currency: 'MXN',
        members: [],
        name: 'Casa',
        type: 'friends',
      },
      isSuccess: true,
    });
    render(<ExpenseForm mode="create" />);
    expect(
      await screen.findByText(
        (_, el) => el?.tagName === 'P' && el.textContent === 'Adding to Casa',
      ),
    ).toBeInTheDocument();
  });

  it('?group= pre-selects the group members and currency', async () => {
    window.history.replaceState(null, '', '/expenses/new?group=g1');
    useGroup.mockReturnValue({
      data: {
        id: 'g1',
        memberIds: ['u1', 'u2'],
        currency: 'EUR',
        members: [],
        name: 'Trip',
        type: 'friends',
      },
      isSuccess: true,
    });

    render(<ExpenseForm mode="create" />);

    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Ana' })).toBeChecked());
    expect(screen.getByRole('checkbox', { name: 'Beto' })).toBeChecked();
    expect(screen.getByLabelText(/Currency/i)).toHaveValue('EUR');
  });

  it('an unresolved ?group= id is ignored with a non-blocking notice, falling back to friends + self', async () => {
    window.history.replaceState(null, '', '/expenses/new?group=missing');
    useGroup.mockReturnValue({ data: null, isSuccess: true });

    render(<ExpenseForm mode="create" />);

    expect(await screen.findByText(/couldn't find that group/i)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Ana' })).toBeChecked());
    expect(screen.getByRole('checkbox', { name: 'Beto' })).toBeChecked();
  });

  it('?event= belonging to a group is treated as a group expense: candidates + currency + payload come from the group (coordinator review)', async () => {
    window.history.replaceState(null, '', '/expenses/new?event=ev1');
    const location = stubLocationAssign();
    useEvent.mockReturnValue({
      data: { id: 'ev1', memberIds: ['u1', 'u2'], groupId: 'g1', name: 'Trip' },
      isSuccess: true,
    });
    useGroup.mockReturnValue({
      data: {
        id: 'g1',
        memberIds: ['u1', 'u2', 'u3'],
        currency: 'EUR',
        members: [],
        name: 'Group',
        type: 'friends',
      },
      isSuccess: true,
    });

    const user = userEvent.setup();
    render(<ExpenseForm mode="create" />);

    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Ana' })).toBeChecked());
    expect(screen.getByRole('checkbox', { name: 'Beto' })).toBeChecked();
    expect(screen.getByLabelText(/Currency/i)).toHaveValue('EUR');

    await user.type(screen.getByLabelText(/description/i), 'Tacos');
    await user.type(screen.getByLabelText(/^amount/i), '100');
    await user.click(screen.getByRole('button', { name: /save expense/i }));

    await waitFor(() => expect(createMutateAsync).toHaveBeenCalledTimes(1));
    const { input } = createMutateAsync.mock.calls[0]![0];
    expect(input.groupId).toBe('g1');
    expect(input.memberIds.slice().sort()).toEqual(['u1', 'u2', 'u3']);
    location.restore();
  });

  it('?event= with no group offers EVERY event member (friend or not) and writes eventId; no friend filter, no notice (ADR 0013)', async () => {
    window.history.replaceState(null, '', '/expenses/new?event=ev1');
    const location = stubLocationAssign();
    useEvent.mockReturnValue({
      data: {
        id: 'ev1',
        memberIds: ['u1', 'u2', 'u3'],
        groupId: null,
        preferredCurrency: 'MXN',
        name: 'Party',
      },
      isSuccess: true,
    });
    // Only u2 is an accepted friend — u3 is an event member but NOT a friend.
    useFriends.mockReturnValue({
      data: [{ users: ['u1', 'u2'], status: 'accepted', requestedBy: 'u1' }],
      isSuccess: true,
    });

    const user = userEvent.setup();
    render(<ExpenseForm mode="create" />);

    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Ana' })).toBeChecked());
    expect(screen.getByRole('checkbox', { name: 'Beto' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Caro' })).toBeChecked();
    expect(screen.getByLabelText(/Currency/i)).toHaveValue('MXN');
    expect(
      screen.queryByText(/aren't in your friends yet|isn't in your friends yet/i),
    ).not.toBeInTheDocument();

    await user.type(screen.getByLabelText(/description/i), 'Tacos');
    await user.type(screen.getByLabelText(/^amount/i), '100');
    await user.click(screen.getByRole('button', { name: /save expense/i }));

    await waitFor(() => expect(createMutateAsync).toHaveBeenCalledTimes(1));
    const { input } = createMutateAsync.mock.calls[0]![0];
    expect(input.groupId).toBeNull();
    expect(input.eventId).toBe('ev1');
    expect(input.memberIds.slice().sort()).toEqual(['u1', 'u2', 'u3']);
    location.restore();
  });

  it('?event= whose group the viewer cannot see falls back to an event expense with every member, no "couldn\'t find" notice', async () => {
    window.history.replaceState(null, '', '/expenses/new?event=ev1');
    const location = stubLocationAssign();
    useEvent.mockReturnValue({
      data: {
        id: 'ev1',
        memberIds: ['u1', 'u2'],
        groupId: 'g-hidden',
        preferredCurrency: 'MXN',
        name: 'Trip',
      },
      isSuccess: true,
    });
    useGroup.mockReturnValue({ data: null, isSuccess: true });

    const user = userEvent.setup();
    render(<ExpenseForm mode="create" />);

    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Beto' })).toBeChecked());
    expect(screen.queryByText(/couldn't find that event/i)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/description/i), 'Tacos');
    await user.type(screen.getByLabelText(/^amount/i), '100');
    await user.click(screen.getByRole('button', { name: /save expense/i }));

    await waitFor(() => expect(createMutateAsync).toHaveBeenCalledTimes(1));
    const { input } = createMutateAsync.mock.calls[0]![0];
    expect(input.groupId).toBeNull();
    expect(input.eventId).toBe('ev1');
    location.restore();
  });

  it("?event= in a group that a member of the event has left stays an event expense (member_ids must stay within a group expense's group)", async () => {
    window.history.replaceState(null, '', '/expenses/new?event=ev1');
    const location = stubLocationAssign();
    useEvent.mockReturnValue({
      data: { id: 'ev1', memberIds: ['u1', 'u2', 'u3'], groupId: 'g1', name: 'Trip' },
      isSuccess: true,
    });
    useGroup.mockReturnValue({
      data: {
        id: 'g1',
        memberIds: ['u1', 'u2'],
        currency: 'EUR',
        members: [],
        name: 'Group',
        type: 'friends',
      },
      isSuccess: true,
    });

    const user = userEvent.setup();
    render(<ExpenseForm mode="create" />);

    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Caro' })).toBeChecked());
    await user.type(screen.getByLabelText(/description/i), 'Tacos');
    await user.type(screen.getByLabelText(/^amount/i), '100');
    await user.click(screen.getByRole('button', { name: /save expense/i }));

    await waitFor(() => expect(createMutateAsync).toHaveBeenCalledTimes(1));
    const { input } = createMutateAsync.mock.calls[0]![0];
    expect(input.groupId).toBeNull();
    expect(input.eventId).toBe('ev1');
    expect(input.memberIds.slice().sort()).toEqual(['u1', 'u2', 'u3']);
    location.restore();
  });
});

describe('ExpenseForm — no-group RLS invariant (defensive pre-submit check)', () => {
  it('blocks submit with a generic inline message when a participant stops being an accepted friend after being selected', async () => {
    window.history.replaceState(null, '', '/expenses/new?friend=u2');
    useFriends.mockReturnValue({
      data: [{ users: ['u1', 'u2'], status: 'accepted', requestedBy: 'u1' }],
      isSuccess: true,
    });

    const user = userEvent.setup();
    const { rerender } = render(<ExpenseForm mode="create" />);
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Beto' })).toBeChecked());

    await user.type(screen.getByLabelText(/description/i), 'Tacos');
    await user.type(screen.getByLabelText(/^amount/i), '100');

    // The friendship is revoked out from under the already-selected participant
    // (e.g. a live query update) — the form's own selection state doesn't
    // auto-prune, which is exactly what the defensive invariant exists for.
    useFriends.mockReturnValue({
      data: [{ users: ['u1', 'u2'], status: 'rejected', requestedBy: 'u1' }],
      isSuccess: true,
    });
    rerender(<ExpenseForm mode="create" />);

    await user.click(screen.getByRole('button', { name: /save expense/i }));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(createMutateAsync).not.toHaveBeenCalled();
  });
});

describe('ExpenseForm — edit mode no longer needs friendship with everyone on the row (ADR 0013)', () => {
  it('a no-group expense with a non-friend member is editable: no notice, Save enabled, existing members kept without re-validation', async () => {
    const location = stubLocationAssign();
    // No accepted friendship with u2 at all.
    useFriends.mockReturnValue({ data: [], isSuccess: true });
    const expense = makeExpense({
      groupId: null,
      memberIds: ['u1', 'u2'],
      paidBy: 'u1',
      createdBy: 'u1',
    });

    const user = userEvent.setup();
    render(<ExpenseForm mode="edit" expense={expense} />);
    await screen.findByRole('checkbox', { name: 'Ana' });

    expect(
      screen.queryByText(/only someone who is friends with everyone/i),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /save changes/i })).not.toBeDisabled();

    await user.type(screen.getByLabelText(/description/i), '!');
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    // The membership is not part of the patch: the row keeps the members it has (plan B21f sends only changes).
    expect(updateMutateAsync.mock.calls[0]![0].patch).toEqual({ description: 'Tacos!' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    location.restore();
  });

  it('never blocks a group expense, regardless of friendship', async () => {
    useFriends.mockReturnValue({ data: [], isSuccess: true });
    const expense = makeExpense({
      groupId: 'g1',
      memberIds: ['u1', 'u2'],
      paidBy: 'u1',
      createdBy: 'u1',
    });

    render(<ExpenseForm mode="edit" expense={expense} />);
    await screen.findByRole('checkbox', { name: 'Ana' });

    expect(
      screen.queryByText(/only someone who is friends with everyone/i),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /save changes/i })).not.toBeDisabled();
  });

  it('an event expense offers every event member as a candidate on edit', async () => {
    useFriends.mockReturnValue({ data: [], isSuccess: true });
    useEvent.mockReturnValue({
      data: { id: 'ev1', memberIds: ['u1', 'u2', 'u3'], groupId: null, name: 'Party' },
      isSuccess: true,
    });
    const expense = makeExpense({ groupId: null, eventId: 'ev1', memberIds: ['u1', 'u2'] });

    render(<ExpenseForm mode="edit" expense={expense} />);

    expect(await screen.findByRole('checkbox', { name: 'Caro' })).not.toBeChecked();
  });

  it('editing a group expense keeps a member who has since left the group and does not pull in someone who joined later', async () => {
    const location = stubLocationAssign();
    // u3 left the group; u4 joined after the expense was written.
    useGroup.mockReturnValue({
      data: {
        id: 'g1',
        memberIds: ['u1', 'u2', 'u4'],
        currency: 'USD',
        members: [],
        name: 'Group',
        type: 'friends',
      },
      isSuccess: true,
    });
    const expense = makeExpense({
      groupId: 'g1',
      memberIds: ['u1', 'u2', 'u3'],
      splits: [
        { userId: 'u1', amount: 34 },
        { userId: 'u2', amount: 33 },
        { userId: 'u3', amount: 33 },
      ],
      amount: 100,
    });

    const user = userEvent.setup();
    render(<ExpenseForm mode="edit" expense={expense} />);
    await screen.findByRole('checkbox', { name: 'Caro' });
    await user.type(screen.getByLabelText(/description/i), '!');
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    expect(updateMutateAsync.mock.calls[0]![0].patch).not.toHaveProperty('memberIds');
    location.restore();
  });

  it('an event member who is not named on the expense edits it without being added to it', async () => {
    const location = stubLocationAssign();
    $user.set({ ...USER, uid: 'u9' });
    useFriends.mockReturnValue({ data: [], isSuccess: true });
    useEvent.mockReturnValue({
      data: { id: 'ev1', memberIds: ['u1', 'u2', 'u9'], groupId: null, name: 'Party' },
      isSuccess: true,
    });
    const expense = makeExpense({
      groupId: null,
      eventId: 'ev1',
      memberIds: ['u1', 'u2'],
      paidBy: 'u1',
      createdBy: 'u1',
    });

    const user = userEvent.setup();
    render(<ExpenseForm mode="edit" expense={expense} />);
    await screen.findByRole('checkbox', { name: 'Ana' });
    await user.type(screen.getByLabelText(/description/i), '!');
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    // The membership is not part of the patch: the row keeps the members it has (plan B21f sends only changes).
    expect(updateMutateAsync.mock.calls[0]![0].patch).toEqual({ description: 'Tacos!' });
    location.restore();
  });
});

describe('ExpenseForm — create ordering', () => {
  it('generates the id once and calls createWithReceipts with it, then navigates to the detail page', async () => {
    const location = stubLocationAssign();
    const user = userEvent.setup();
    render(<ExpenseForm mode="create" />);
    await screen.findByRole('checkbox', { name: 'Ana' });

    await user.type(screen.getByLabelText(/description/i), 'Tacos');
    await user.type(screen.getByLabelText(/^amount/i), '100');
    await user.click(screen.getByRole('button', { name: /save expense/i }));

    await waitFor(() => expect(createMutateAsync).toHaveBeenCalledTimes(1));
    const call = createMutateAsync.mock.calls[0]![0];
    expect(call.id).toBe('new-id');
    expect(call.input).toMatchObject({ description: 'Tacos', amount: 100, createdBy: 'u1' });
    expect(generateId).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(location.assign).toHaveBeenCalledWith('/expenses/new-id'));
    // Plan B17b amendment (cross-navigation toasts): this is a static MPA —
    // `location.assign` right after is a full page load that would discard
    // a toast fired synchronously before it. `afterNavigation: true` queues
    // it instead (drained by the next page's ToasterIsland).
    expect(notifySuccess).toHaveBeenCalledWith(
      'Expense saved',
      expect.objectContaining({ afterNavigation: true }),
    );
    location.restore();
  });

  it('reports a partial upload failure honestly, but still navigates to the detail page', async () => {
    createMutateAsync.mockResolvedValue({
      expense: { id: 'new-id', groupId: null },
      failedUploadCount: 1,
    });
    const location = stubLocationAssign();
    const user = userEvent.setup();
    render(<ExpenseForm mode="create" />);
    await screen.findByRole('checkbox', { name: 'Ana' });

    await user.type(screen.getByLabelText(/description/i), 'Tacos');
    await user.type(screen.getByLabelText(/^amount/i), '100');
    await user.click(screen.getByRole('button', { name: /save expense/i }));

    await waitFor(() =>
      expect(notifyError).toHaveBeenCalledWith(
        expect.stringMatching(/couldn't be uploaded/i),
        expect.objectContaining({ afterNavigation: true }),
      ),
    );
    await waitFor(() => expect(location.assign).toHaveBeenCalledWith('/expenses/new-id'));
    location.restore();
  });

  it('a failed insert shows a generic error and stays on the form with the typed values intact', async () => {
    createMutateAsync.mockRejectedValue(new Error('permission denied for table expenses'));
    const location = stubLocationAssign();
    const user = userEvent.setup();
    render(<ExpenseForm mode="create" />);
    await screen.findByRole('checkbox', { name: 'Ana' });

    await user.type(screen.getByLabelText(/description/i), 'Tacos');
    await user.type(screen.getByLabelText(/^amount/i), '100');
    await user.click(screen.getByRole('button', { name: /save expense/i }));

    await waitFor(() =>
      expect(notifyError).toHaveBeenCalledWith(expect.not.stringMatching(/permission denied/i)),
    );
    expect(location.assign).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/description/i)).toHaveValue('Tacos');
    location.restore();
  });
});

describe('ExpenseForm — edit mode', () => {
  it('sends only the fields the person changed, with the updatedAt it loaded, and never settledAt', async () => {
    const location = stubLocationAssign();
    const expense = makeExpense();
    const user = userEvent.setup();
    render(<ExpenseForm mode="edit" expense={expense} />);
    await screen.findByRole('checkbox', { name: 'Ana' });

    const description = screen.getByLabelText(/description/i);
    await user.clear(description);
    await user.type(description, 'Tacos al pastor');
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    const call = updateMutateAsync.mock.calls[0]![0];
    expect(call.id).toBe('e1');
    expect(call.patch).toEqual({ description: 'Tacos al pastor' });
    expect(call.expectedUpdatedAt).toBe('2026-02-01T00:00:00.000Z');
    location.restore();
  });

  it('saving with nothing changed writes nothing and goes back to the expense', async () => {
    const location = stubLocationAssign();
    const user = userEvent.setup();
    render(<ExpenseForm mode="edit" expense={makeExpense()} />);
    await screen.findByRole('checkbox', { name: 'Ana' });

    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(location.assign).toHaveBeenCalledWith('/expenses/e1'));
    expect(updateMutateAsync).not.toHaveBeenCalled();
    location.restore();
  });

  it('an expense deleted elsewhere says so, with a way back to the list, and never claims it saved', async () => {
    const { ExpenseNotFoundError } = await import('@/lib/data/repos/expenses');
    updateMutateAsync.mockRejectedValueOnce(new ExpenseNotFoundError('e1'));
    const location = stubLocationAssign();
    const user = userEvent.setup();
    render(<ExpenseForm mode="edit" expense={makeExpense()} />);
    await screen.findByRole('checkbox', { name: 'Ana' });

    await user.type(screen.getByLabelText(/description/i), '!');
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/no longer exists/i);
    expect(screen.getByRole('link', { name: /back to expenses/i })).toHaveAttribute(
      'href',
      '/expenses/list',
    );
    expect(notifySuccess).not.toHaveBeenCalled();
    expect(location.assign).not.toHaveBeenCalled();
    location.restore();
  });

  it('an expense changed elsewhere asks the person to reload and review, keeping what they typed', async () => {
    const { ExpenseConflictError } = await import('@/lib/data/repos/expenses');
    updateMutateAsync.mockRejectedValueOnce(new ExpenseConflictError('e1'));
    const location = stubLocationAssign();
    const user = userEvent.setup();
    render(<ExpenseForm mode="edit" expense={makeExpense()} />);
    await screen.findByRole('checkbox', { name: 'Ana' });

    await user.type(screen.getByLabelText(/description/i), '!');
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/changed since you opened it/i);
    expect(screen.getByLabelText(/description/i)).toHaveValue('Tacos!');
    expect(notifySuccess).not.toHaveBeenCalled();
    expect(location.assign).not.toHaveBeenCalled();
    location.restore();
  });
});

describe('ExpenseForm — friends or profiles that failed to load (plan B21f)', () => {
  it('create: shows an error with Retry instead of a form that only offers "Unknown"', async () => {
    const refetch = vi.fn();
    useFriends.mockReturnValue({ data: undefined, isSuccess: false, isError: true, refetch });
    const user = userEvent.setup();
    render(<ExpenseForm mode="create" />);

    expect(await screen.findByRole('alert')).toHaveTextContent(/something went wrong loading/i);
    expect(screen.queryByRole('button', { name: /save expense/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /retry/i }));
    expect(refetch).toHaveBeenCalled();
  });

  it('create: a failed names lookup is the same error, not "Unknown" people', async () => {
    const refetch = vi.fn();
    useProfiles.mockReturnValue({ data: undefined, isError: true, refetch });
    render(<ExpenseForm mode="create" />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/something went wrong loading/i);
  });
});

describe('ExpenseForm — edit mode (continued)', () => {
  it('re-materializes splits when the amount changes', async () => {
    const location = stubLocationAssign();
    const expense = makeExpense();
    const user = userEvent.setup();
    render(<ExpenseForm mode="edit" expense={expense} />);
    await screen.findByRole('checkbox', { name: 'Ana' });

    const amountInput = screen.getByLabelText(/^amount/i);
    await user.clear(amountInput);
    await user.type(amountInput, '200');
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    const { patch } = updateMutateAsync.mock.calls[0]![0];
    expect(patch.amount).toBe(200);
    const total = patch.splits.reduce((sum: number, s: { amount: number }) => sum + s.amount, 0);
    expect(total).toBeCloseTo(200);
    location.restore();
  });

  it('toasts success (afterNavigation) and navigates to the detail page', async () => {
    const location = stubLocationAssign();
    const expense = makeExpense();
    const user = userEvent.setup();
    render(<ExpenseForm mode="edit" expense={expense} />);
    await screen.findByRole('checkbox', { name: 'Ana' });

    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(location.assign).toHaveBeenCalledWith('/expenses/e1'));
    // Plan B17b amendment: edit-mode's save is the same "notify, then
    // location.assign" shape as create — queued so it survives the reload.
    expect(notifySuccess).toHaveBeenCalledWith(
      'Expense saved',
      expect.objectContaining({ afterNavigation: true }),
    );
    location.restore();
  });

  it('reports a partial upload failure honestly (afterNavigation), but still navigates to the detail page', async () => {
    addReceiptsMutateAsync.mockResolvedValue({
      expense: { id: 'e1', images: [] },
      failedUploadCount: 1,
    });
    const location = stubLocationAssign();
    const expense = makeExpense();
    const user = userEvent.setup();
    render(<ExpenseForm mode="edit" expense={expense} />);
    await screen.findByRole('checkbox', { name: 'Ana' });

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['x'], 'receipt.jpg', { type: 'image/jpeg' });
    await user.upload(fileInput, file);
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(location.assign).toHaveBeenCalledWith('/expenses/e1'));
    expect(notifyError).toHaveBeenCalledWith(
      expect.stringMatching(/couldn't be uploaded/i),
      expect.objectContaining({ afterNavigation: true }),
    );
    location.restore();
  });
});

describe('ExpenseForm — double submit', () => {
  it('disables the submit button with aria-busy while a mutation is pending', () => {
    useCreateExpenseWithReceipts.mockReturnValue({
      mutateAsync: createMutateAsync,
      isPending: true,
    });
    render(<ExpenseForm mode="create" />);
    const button = screen.getByRole('button', { name: /saving/i });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
  });
});

describe('ExpenseForm — heading ownership', () => {
  it("never renders its own <h1> — the mounting island/route view owns the page's one <h1> outside the auth gate (axe page-has-heading-one)", () => {
    render(<ExpenseForm mode="create" />);
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument();
  });
});

/**
 * Plan B19c (risk:high, ADR 0015): with no connection Save is `aria-disabled`
 * with the shared sentence next to it, nothing is sent, nothing typed is lost,
 * and the button works again on reconnect with no reload. A connection that
 * drops MID-submit takes the existing error path: the plain failure text, never
 * a success.
 */
describe('ExpenseForm — offline (plan B19c)', () => {
  afterEach(() => {
    restoreOnLine();
  });

  async function fillCreate(user: ReturnType<typeof userEvent.setup>) {
    await screen.findByRole('checkbox', { name: 'Ana' });
    await user.type(screen.getByLabelText(/description/i), 'Tacos');
    await user.type(screen.getByLabelText(/^amount/i), '100');
  }

  it('create: Save is blocked and explained, keeps what was typed, and works again on reconnect', async () => {
    const location = stubLocationAssign();
    const user = userEvent.setup();
    render(<ExpenseForm mode="create" />);
    await fillCreate(user);
    expect(screen.queryByText(OFFLINE_SENTENCE)).not.toBeInTheDocument();

    setOnLine(false);
    const save = screen.getByRole('button', { name: /save expense/i });
    expectBlocked(save);
    expect(screen.getByText(OFFLINE_SENTENCE)).toBeVisible();

    await user.click(save);
    await user.type(screen.getByLabelText(/description/i), '{Enter}'); // Enter submits a form too
    expect(createMutateAsync).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/description/i)).toHaveValue('Tacos');
    expect(screen.getByLabelText(/^amount/i)).toHaveValue('100');

    setOnLine(true);
    expectWritable(save);
    expect(screen.queryByText(OFFLINE_SENTENCE)).not.toBeInTheDocument();
    await user.click(save);
    await waitFor(() => expect(createMutateAsync).toHaveBeenCalledTimes(1));
    location.restore();
  });

  it('create: a connection that drops mid-submit shows the plain failure, never success, and keeps the form', async () => {
    createMutateAsync.mockImplementation(async () => {
      setOnLine(false);
      throw new TypeError('Failed to fetch');
    });
    const location = stubLocationAssign();
    const user = userEvent.setup();
    render(<ExpenseForm mode="create" />);
    await fillCreate(user);
    await user.click(screen.getByRole('button', { name: /save expense/i }));

    await waitFor(() =>
      expect(notifyError).toHaveBeenCalledWith('Could not save this expense. Please try again.'),
    );
    expect(notifySuccess).not.toHaveBeenCalled();
    expect(location.assign).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/description/i)).toHaveValue('Tacos');
    location.restore();
  });

  it('create: the repo refusing an offline write reads as the shared sentence', async () => {
    createMutateAsync.mockRejectedValue(new OfflineWriteError());
    const location = stubLocationAssign();
    const user = userEvent.setup();
    render(<ExpenseForm mode="create" />);
    await fillCreate(user);
    await user.click(screen.getByRole('button', { name: /save expense/i }));
    await waitFor(() => expect(notifyError).toHaveBeenCalledWith(OFFLINE_SENTENCE));
    expect(notifySuccess).not.toHaveBeenCalled();
    location.restore();
  });

  it('edit: Save changes and every remove-receipt button are blocked and explained, then enabled on reconnect', async () => {
    const location = stubLocationAssign();
    const user = userEvent.setup();
    render(<ExpenseForm mode="edit" expense={makeExpense({ images: ['expenses/e1/a.jpg'] })} />);
    await screen.findByRole('checkbox', { name: 'Ana' });

    setOnLine(false);
    const save = screen.getByRole('button', { name: /save changes/i });
    const removeReceipt = screen.getByRole('button', { name: /remove existing receipt/i });
    expectBlocked(save);
    expectBlocked(removeReceipt);

    await user.click(save);
    await user.click(removeReceipt);
    expect(updateMutateAsync).not.toHaveBeenCalled();
    expect(removeReceiptMutateAsync).not.toHaveBeenCalled();

    setOnLine(true);
    expectWritable(save);
    expectWritable(removeReceipt);
    await user.click(removeReceipt);
    await waitFor(() => expect(removeReceiptMutateAsync).toHaveBeenCalledTimes(1));
    location.restore();
  });
});
