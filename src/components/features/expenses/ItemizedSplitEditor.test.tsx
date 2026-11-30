// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ItemizedSplitEditor } from './ItemizedSplitEditor';
import type { ItemizedResult } from './itemized-shared';
import {
  DINNER_EXTRAS,
  DINNER_ITEMS,
  DINNER_NAMES,
  DINNER_SPLITS,
  DINNER_TOTAL,
} from './itemized-fixtures';

/**
 * F5b (risk:high): the By item editor, on its own. The money maths is `domain/itemize.ts` (F5a); these tests
 * pin what the editor adds: accessible fieldsets and pressed toggles, the non-blocking mismatch message and its
 * one-tap fix, the keyboard flow, and ONE polite announcement of the per-person totals.
 */
const PARTICIPANTS = ['u1', 'u2', 'u3', 'u4'];

function setup(props: Partial<React.ComponentProps<typeof ItemizedSplitEditor>> = {}) {
  const onResult = vi.fn<(result: ItemizedResult) => void>();
  const view = render(
    <ItemizedSplitEditor
      participantIds={PARTICIPANTS}
      names={DINNER_NAMES}
      currency="USD"
      payerId="u1"
      receiptTotal={DINNER_TOTAL}
      initialItems={DINNER_ITEMS}
      initialExtras={DINNER_EXTRAS}
      onResult={onResult}
      {...props}
    />,
  );
  const last = (): ItemizedResult => onResult.mock.calls.at(-1)![0];
  return { ...view, onResult, last };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('ItemizedSplitEditor: structure and results', () => {
  it('reports the dinner as exact splits that sum to the receipt total', () => {
    const { last } = setup();
    const result = last();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.splits).toEqual(DINNER_SPLITS);
    expect(result.splits.reduce((s, x) => s + Math.round(x.amount * 100), 0)).toBe(5225);
    expect(result.items).toEqual(DINNER_ITEMS);
    expect(result.extras).toEqual(DINNER_EXTRAS);
  });

  it('renders each line as a fieldset whose legend names it, and the toggles as pressed buttons', async () => {
    const user = userEvent.setup();
    setup();
    const wine = screen.getByRole('group', { name: 'Item 2: Wine' });
    const ana = within(wine).getByRole('button', { name: 'Ana had Wine' });
    const caro = within(wine).getByRole('button', { name: 'Caro had Wine' });
    expect(ana).toHaveAttribute('aria-pressed', 'true');
    expect(caro).toHaveAttribute('aria-pressed', 'false');
    expect(within(wine).getByRole('button', { name: 'Everyone had Wine' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    await user.click(caro);
    expect(caro).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(wine).getByRole('button', { name: 'Dana had Wine' }));
    expect(within(wine).getByRole('button', { name: 'Everyone had Wine' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('the Everyone chip selects every participant on a line in one tap', async () => {
    const user = userEvent.setup();
    const { last } = setup();
    const tiramisu = screen.getByRole('group', { name: 'Item 3: Tiramisu' });
    await user.click(within(tiramisu).getByRole('button', { name: 'Everyone had Tiramisu' }));
    for (const name of ['Ana', 'Beto', 'Caro', 'Dana']) {
      expect(
        within(tiramisu).getByRole('button', { name: `${name} had Tiramisu` }),
      ).toHaveAttribute('aria-pressed', 'true');
    }
    // The shares move, the receipt total still holds.
    const result = last();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.splits.reduce((s, x) => s + Math.round(x.amount * 100), 0)).toBe(5225);
    expect(result.splits.find((x) => x.userId === 'u4')!.amount).toBeGreaterThan(3.3);
  });

  it('Enter in a price field adds a line and focuses its name', async () => {
    const user = userEvent.setup();
    setup({ initialItems: undefined, initialExtras: undefined, receiptTotal: null });
    const first = screen.getByRole('group', { name: 'Item 1' });
    await user.type(within(first).getByRole('textbox', { name: 'Price' }), '12.50{Enter}');
    const second = screen.getByRole('group', { name: 'Item 2' });
    expect(within(second).getByRole('textbox', { name: 'Name' })).toHaveFocus();
  });

  it('a new line defaults to everyone', () => {
    setup({ initialItems: undefined, initialExtras: undefined, receiptTotal: null });
    const first = screen.getByRole('group', { name: 'Item 1' });
    expect(within(first).getByRole('button', { name: 'Everyone had Item 1' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('blocks with a reason when a line has nobody on it', async () => {
    const user = userEvent.setup();
    const { last } = setup();
    const tiramisu = screen.getByRole('group', { name: 'Item 3: Tiramisu' });
    await user.click(within(tiramisu).getByRole('button', { name: 'Caro had Tiramisu' }));
    const result = last();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/Item 3/);
  });
});

describe('ItemizedSplitEditor: the receipt total check', () => {
  it('says how far off the items are, without blocking the page, and fixes it in one tap', async () => {
    const user = userEvent.setup();
    const { last } = setup({ receiptTotal: 54.25 });

    const message = screen.getByText(/Items add up to 52\.25, 2\.00 less than the receipt total/);
    expect(message).toHaveAttribute('id', 'itemized-mismatch');
    expect(message).toHaveTextContent(/Add the missing item or assign the difference/);
    // Not a live region: the per-person sentence is the only announcement.
    expect(message.closest('[aria-live]')).toBeNull();
    expect(last().ok).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Split the difference equally' }));
    expect(screen.queryByText(/Items add up to/)).not.toBeInTheDocument();
    const result = last();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.splits.reduce((s, x) => s + Math.round(x.amount * 100), 0)).toBe(5425);
    expect(result.extras).toHaveLength(2);
  });

  it('says "more than" when the items overshoot', () => {
    setup({ receiptTotal: 50.25 });
    expect(
      screen.getByText(/Items add up to 52\.25, 2\.00 more than the receipt total/),
    ).toBeInTheDocument();
  });

  it('refuses an equal discount that would give someone a negative share, in names', () => {
    const { last } = setup({
      initialExtras: [{ kind: 'discount', mode: 'amount', value: 20, distribution: 'equal' }],
      receiptTotal: 27.5,
    });
    expect(
      screen.getByText(
        'The discount would give Dana a negative share. Spread it in proportion to the items instead.',
      ),
    ).toBeInTheDocument();
    expect(last().ok).toBe(false);
  });
});

describe('ItemizedSplitEditor: the per-person announcement', () => {
  it('has one polite live region, silent on mount', () => {
    setup();
    const regions = screen.getAllByRole('status');
    expect(regions).toHaveLength(1);
    expect(regions[0]).toHaveAttribute('aria-live', 'polite');
    expect(regions[0]).toBeEmptyDOMElement();
  });

  it('announces the per-person totals once, as one sentence, after 500 ms of quiet', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    setup();
    const region = screen.getByRole('status');

    const tiramisu = screen.getByRole('group', { name: 'Item 3: Tiramisu' });
    await user.click(within(tiramisu).getByRole('button', { name: 'Dana had Tiramisu' }));
    await user.click(within(tiramisu).getByRole('button', { name: 'Dana had Tiramisu' }));
    await user.click(within(tiramisu).getByRole('button', { name: 'Dana had Tiramisu' }));
    await user.click(within(tiramisu).getByRole('button', { name: 'Dana had Tiramisu' }));
    // Four quick changes, nothing spoken yet.
    expect(region).toBeEmptyDOMElement();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    // One sentence for all four changes (they end where they began).
    expect(region).toHaveTextContent(
      'Per person: Ana 18.70, Beto 18.70, Caro 11.55, Dana 3.30. Total 52.25.',
    );
  });
});
