// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AuthUser } from '@cyber-eco/types';
import type { Expense } from '@/schemas/expense';
import { $authReady, $profile, $user } from '@/stores/session';
import { OFFLINE_SENTENCE, expectBlocked, restoreOnLine, setOnLine } from '@/tests/offline-helpers';
import {
  DINNER_EXTRAS,
  DINNER_ITEMS,
  DINNER_NAMES,
  DINNER_SPLITS,
  DINNER_TOTAL,
} from './itemized-fixtures';

/**
 * F5b (risk:high, spec F5 §3-§6, §9): the expense form's "By item" split method. The stored `splitType` stays
 * `exact` with materialised `splits` (balances read only those); `items` and `itemExtras` ride along as flat
 * top-level overflow fields. Same harness as `ExpenseForm.test.tsx`.
 */
// Building a whole dinner through the real form is slow under a loaded full-suite run.
vi.setConfig({ testTimeout: 30000 });

const { atom } = await import('nanostores');
const $preferredCurrency = atom('USD');
vi.mock('@/stores/preferences', () => ({ $preferredCurrency }));

const { notifySuccess, notifyError } = vi.hoisted(() => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
}));
vi.mock('@/stores/notifications', () => ({ notifySuccess, notifyError }));

const { generateId } = vi.hoisted(() => ({ generateId: vi.fn(() => 'new-id') }));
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

const { ExpenseForm } = await import('./ExpenseForm');

const USER: AuthUser = {
  uid: 'u1',
  email: 'ana@example.com',
  displayName: 'Ana',
  photoURL: null,
  emailVerified: true,
};

let createMutateAsync: ReturnType<typeof vi.fn>;
let updateMutateAsync: ReturnType<typeof vi.fn>;

beforeEach(() => {
  $user.set(USER);
  $profile.set(null);
  $authReady.set(true);
  $preferredCurrency.set('USD');
  window.history.replaceState(null, '', '/expenses/new');
  useGroup.mockReturnValue({ data: undefined, isSuccess: false });
  useEvent.mockReturnValue({ data: undefined, isSuccess: false });
  useFriends.mockReturnValue({
    data: [
      { users: ['u1', 'u2'], status: 'accepted', requestedBy: 'u1' },
      { users: ['u1', 'u3'], status: 'accepted', requestedBy: 'u1' },
      { users: ['u1', 'u4'], status: 'accepted', requestedBy: 'u1' },
    ],
    isSuccess: true,
  });
  useProfiles.mockImplementation((ids: string[]) => ({
    data: ids.map((id) => ({ id, name: DINNER_NAMES[id] ?? id, avatarUrl: null })),
    isError: false,
  }));
  createMutateAsync = vi
    .fn()
    .mockResolvedValue({ expense: { id: 'new-id', groupId: null }, failedUploadCount: 0 });
  useCreateExpenseWithReceipts.mockReturnValue({
    mutateAsync: createMutateAsync,
    isPending: false,
  });
  updateMutateAsync = vi.fn().mockResolvedValue({ id: 'e1' });
  useUpdateExpense.mockReturnValue({ mutateAsync: updateMutateAsync, isPending: false });
  useAddReceipts.mockReturnValue({
    mutateAsync: vi.fn().mockResolvedValue({ expense: { id: 'e1' }, failedUploadCount: 0 }),
    isPending: false,
  });
  useRemoveReceipt.mockReturnValue({ mutateAsync: vi.fn(), isPending: false });
  generateId.mockReturnValue('new-id');
  // The form navigates after a save; a full-page load is not what these tests are about.
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, assign: vi.fn() },
  });
});

afterEach(() => {
  restoreOnLine();
  vi.clearAllMocks();
});

function itemizedExpense(overrides: Partial<Expense> = {}): Expense {
  return {
    id: 'e1',
    groupId: null,
    description: 'Dinner',
    amount: DINNER_TOTAL,
    currency: 'USD',
    paidBy: 'u1',
    splitType: 'exact',
    splits: DINNER_SPLITS,
    date: '2026-05-01',
    memberIds: ['u1', 'u2', 'u3', 'u4'],
    createdBy: 'u1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-02-01T00:00:00.000Z',
    notes: '',
    images: [],
    items: DINNER_ITEMS,
    itemExtras: DINNER_EXTRAS,
    ...overrides,
  };
}

type User = ReturnType<typeof userEvent.setup>;

/** Chooses "By item" and waits for the lazy editor. */
async function chooseByItem(user: User) {
  await screen.findByRole('checkbox', { name: 'Ana' });
  await user.click(screen.getByRole('radio', { name: 'By item' }));
  return screen.findByRole('group', { name: 'Item 1' });
}

async function fillLine(user: User, legend: RegExp | string, name: string, price: string) {
  const group = screen.getByRole('group', { name: legend });
  await user.type(within(group).getByRole('textbox', { name: 'Name' }), name);
  await user.type(within(group).getByRole('textbox', { name: 'Price' }), price);
}

async function buildDinner(user: User, total = '52.25') {
  await user.type(screen.getByLabelText(/description/i), 'Dinner');
  await chooseByItem(user);
  await user.type(screen.getByLabelText(/receipt total/i), total);

  await fillLine(user, 'Item 1', 'Margherita', '12');
  await user.click(screen.getByRole('button', { name: 'Add item' }));
  await fillLine(user, 'Item 2', 'Wine', '28');
  const wine = screen.getByRole('group', { name: 'Item 2: Wine' });
  await user.click(within(wine).getByRole('button', { name: 'Caro had Wine' }));
  await user.click(within(wine).getByRole('button', { name: 'Dana had Wine' }));
  await user.click(screen.getByRole('button', { name: 'Add item' }));
  await fillLine(user, 'Item 3', 'Tiramisu', '7.5');
  const tiramisu = screen.getByRole('group', { name: 'Item 3: Tiramisu' });
  for (const who of ['Ana', 'Beto', 'Dana']) {
    await user.click(within(tiramisu).getByRole('button', { name: `${who} had Tiramisu` }));
  }
  await user.click(screen.getByRole('button', { name: 'Add tax, tip or service' }));
  const extra = screen.getByRole('group', { name: 'Extra 1' });
  await user.selectOptions(within(extra).getByRole('combobox', { name: 'Type' }), 'service');
  await user.type(within(extra).getByRole('textbox', { name: 'Value' }), '10');
}

describe('ExpenseForm: By item (create)', () => {
  it('offers By item beside Equal, Percentage and Exact, and keeps Equal the default', async () => {
    render(<ExpenseForm mode="create" />);
    await screen.findByRole('checkbox', { name: 'Ana' });
    const radios = screen.getAllByRole('radio').map((r) => r.getAttribute('aria-label'));
    expect(radios).toEqual(['Split equally', 'Exact amounts', 'Percentage', 'By item']);
    expect(screen.getByRole('radio', { name: 'Split equally' })).toBeChecked();
    expect(screen.queryByRole('group', { name: 'Item 1' })).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^amount/i)).toBeInTheDocument();
  });

  it('turns the amount field into the receipt total', async () => {
    const user = userEvent.setup();
    render(<ExpenseForm mode="create" />);
    await chooseByItem(user);
    expect(screen.getByLabelText(/receipt total/i)).toBeInTheDocument();
  });

  it('the dinner through the form saves exact splits A 18.70, B 18.70, C 11.55, D 3.30 plus items and itemExtras', async () => {
    const user = userEvent.setup();
    render(<ExpenseForm mode="create" />);
    await buildDinner(user);

    const save = screen.getByRole('button', { name: 'Save expense' });
    expect(save).not.toHaveAttribute('aria-disabled');
    await user.click(save);

    await waitFor(() => expect(createMutateAsync).toHaveBeenCalledTimes(1));
    const { id, input } = createMutateAsync.mock.calls[0]![0] as {
      id: string;
      input: import('@/schemas/expense').CreateExpenseInput;
    };
    expect(id).toBe('new-id');
    expect(input.splitType).toBe('exact');
    expect(input.amount).toBe(52.25);
    const byUser = Object.fromEntries(input.splits.map((s) => [s.userId, s.amount]));
    expect(byUser).toEqual({ u1: 18.7, u2: 18.7, u3: 11.55, u4: 3.3 });
    expect(Math.round(input.splits.reduce((s, x) => s + x.amount * 100, 0))).toBe(5225);
    // Flat top-level overflow fields, never a field called `extra`.
    expect(
      input.items!.map((i) => ({ name: i.name, amount: i.amount, userIds: i.userIds })),
    ).toEqual([
      { name: 'Margherita', amount: 12, userIds: ['u1', 'u2', 'u3', 'u4'] },
      { name: 'Wine', amount: 28, userIds: ['u1', 'u2'] },
      { name: 'Tiramisu', amount: 7.5, userIds: ['u3'] },
    ]);
    expect(input.itemExtras).toEqual(DINNER_EXTRAS);
    expect(Object.keys(input)).not.toContain('extra');
    expect(input.memberIds.sort()).toEqual(['u1', 'u2', 'u3', 'u4']);
  });

  it('keeps Save blocked, with the reason, until the items match the receipt total, and fixes it in one tap', async () => {
    const user = userEvent.setup();
    render(<ExpenseForm mode="create" />);
    await buildDinner(user, '54.25');

    const save = screen.getByRole('button', { name: 'Save expense' });
    expect(save).toHaveAttribute('aria-disabled', 'true');
    expect(save).not.toHaveAttribute('disabled');
    expect(save).toHaveAccessibleDescription(/receipt total/i);
    // The mismatch sentence is tied to the total field.
    expect(screen.getByLabelText(/receipt total/i)).toHaveAccessibleDescription(
      /Items add up to 52\.25, 2\.00 less than the receipt total/,
    );

    await user.click(save);
    expect(createMutateAsync).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Split the difference equally' }));
    expect(save).not.toHaveAttribute('aria-disabled');
    await user.click(save);
    await waitFor(() => expect(createMutateAsync).toHaveBeenCalledTimes(1));
    const { input } = createMutateAsync.mock.calls[0]![0] as {
      input: import('@/schemas/expense').CreateExpenseInput;
    };
    expect(Math.round(input.splits.reduce((s, x) => s + x.amount * 100, 0))).toBe(5425);
    expect(input.itemExtras).toHaveLength(2);
  });

  it('still follows ADR 0015: offline, Save is blocked by the offline sentence and nothing is written', async () => {
    const user = userEvent.setup();
    render(<ExpenseForm mode="create" />);
    await buildDinner(user);
    setOnLine(false);
    const save = screen.getByRole('button', { name: 'Save expense' });
    expectBlocked(save);
    expect(screen.getAllByText(OFFLINE_SENTENCE).length).toBeGreaterThan(0);
    await user.click(save);
    expect(createMutateAsync).not.toHaveBeenCalled();
    // What was typed stays put.
    expect(screen.getByRole('group', { name: 'Item 2: Wine' })).toBeInTheDocument();
  });

  it('shows no receipt strip when the form has no receipts', async () => {
    const user = userEvent.setup();
    render(<ExpenseForm mode="create" />);
    await chooseByItem(user);
    expect(screen.queryByText('Receipt for reference')).not.toBeInTheDocument();
  });
});

describe('ExpenseForm: By item (edit)', () => {
  it('reopens an expense that already has items in By item mode', async () => {
    render(<ExpenseForm mode="edit" expense={itemizedExpense()} />);
    expect(await screen.findByRole('group', { name: 'Item 2: Wine' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'By item' })).toBeChecked();
    expect(screen.getByLabelText(/receipt total/i)).toHaveValue('52.25');
    const wine = screen.getByRole('group', { name: 'Item 2: Wine' });
    expect(within(wine).getByRole('button', { name: 'Ana had Wine' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(wine).getByRole('button', { name: 'Caro had Wine' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('writes nothing when nothing changed', async () => {
    const user = userEvent.setup();
    render(<ExpenseForm mode="edit" expense={itemizedExpense()} />);
    await screen.findByRole('group', { name: 'Item 1: Margherita' });
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(window.location.assign).toHaveBeenCalled());
    expect(updateMutateAsync).not.toHaveBeenCalled();
  });

  it('editing one line recomputes the splits and patches items with the new line', async () => {
    const user = userEvent.setup();
    render(<ExpenseForm mode="edit" expense={itemizedExpense()} />);
    const wine = await screen.findByRole('group', { name: 'Item 2: Wine' });
    const price = within(wine).getByRole('textbox', { name: 'Price' });
    await user.clear(price);
    await user.type(price, '30');
    const total = screen.getByLabelText(/receipt total/i);
    await user.clear(total);
    await user.type(total, '54.45');

    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    const { patch } = updateMutateAsync.mock.calls[0]![0] as {
      patch: Partial<import('@/schemas/expense').Expense>;
    };
    expect(patch.amount).toBe(54.45);
    expect(patch.splitType).toBeUndefined(); // still exact
    expect(patch.items!.find((i) => i.id === 'wine')!.amount).toBe(30);
    expect(Math.round(patch.splits!.reduce((s, x) => s + x.amount * 100, 0))).toBe(5445);
    expect(patch).not.toHaveProperty('itemExtras'); // unchanged, so not rewritten
  });

  it('choosing another method clears items and itemExtras on the row (null merges over the old keys)', async () => {
    const user = userEvent.setup();
    render(<ExpenseForm mode="edit" expense={itemizedExpense()} />);
    await screen.findByRole('group', { name: 'Item 1: Margherita' });
    await user.click(screen.getByRole('radio', { name: 'Split equally' }));
    expect(screen.queryByRole('group', { name: 'Item 1: Margherita' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
    const { patch } = updateMutateAsync.mock.calls[0]![0] as { patch: Record<string, unknown> };
    expect(patch.splitType).toBe('equal');
    expect(patch.items).toBeNull();
    expect(patch.itemExtras).toBeNull();
  });

  it('shows the receipt for reference beside the editor when the expense has one', async () => {
    render(
      <ExpenseForm mode="edit" expense={itemizedExpense({ images: ['expenses/e1/a.jpg'] })} />,
    );
    expect(await screen.findByText('Receipt for reference')).toBeInTheDocument();
  });

  it('an item naming someone unknown still opens, as Someone', async () => {
    render(
      <ExpenseForm
        mode="edit"
        expense={itemizedExpense({
          items: [{ id: 'x', name: 'Mystery', amount: 52.25, userIds: ['u1', 'ghost'] }],
          itemExtras: [],
          splits: [
            { userId: 'u1', amount: 26.13 },
            { userId: 'ghost', amount: 26.12 },
          ],
        })}
      />,
    );
    const group = await screen.findByRole('group', { name: 'Item 1: Mystery' });
    expect(within(group).getByRole('button', { name: 'Someone had Mystery' })).toBeInTheDocument();
  });
});
