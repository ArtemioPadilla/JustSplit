// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Expense } from '@/schemas/expense';
import { ExpenseItems } from './ExpenseItems';
import {
  DINNER_EXTRAS,
  DINNER_ITEMS,
  DINNER_NAMES,
  DINNER_SPLITS,
  DINNER_TOTAL,
} from './itemized-fixtures';

/**
 * F5b (risk:high, spec F5 §3-§4): the expense detail's "Items" section. `items` is descriptive and unprotected
 * (no policy inspects `extra`, ADR 0002), so the view recomputes the splits and, when they disagree with the saved
 * `splits`, says so and offers Edit. It never rewrites anything: the saved split is what counts.
 */
function expense(overrides: Partial<Expense> = {}): Expense {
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
    items: DINNER_ITEMS,
    itemExtras: DINNER_EXTRAS,
    ...overrides,
  };
}

const MISMATCH = /These items don't match the saved split\. The saved split is what counts/;

describe('ExpenseItems', () => {
  it('lists the items in a table with an assignment chip per person', () => {
    render(<ExpenseItems expense={expense()} names={DINNER_NAMES} viewerId="u3" editHref="/e" />);
    const table = screen.getByRole('table', { name: 'Items' });
    const wine = within(table).getByRole('row', { name: /Wine/ });
    expect(within(wine).getByText('28.00')).toBeInTheDocument();
    expect(within(wine).getByText('Ana')).toBeInTheDocument();
    expect(within(wine).getByText('Beto')).toBeInTheDocument();
    expect(within(wine).queryByText('Caro')).not.toBeInTheDocument();
    const pizza = within(table).getByRole('row', { name: /Margherita/ });
    expect(within(pizza).getAllByRole('listitem')).toHaveLength(4);
    expect(within(table).getByRole('row', { name: /Service/ })).toHaveTextContent('10%');
    expect(screen.queryByText(MISMATCH)).not.toBeInTheDocument();
  });

  it('explains the viewer share line by line, in a disclosure', async () => {
    const user = userEvent.setup();
    render(<ExpenseItems expense={expense()} names={DINNER_NAMES} viewerId="u3" editHref="/e" />);
    const summary = screen.getByText('How your share was computed');
    await user.click(summary);
    const details = summary.closest('details')!;
    expect(details).toHaveAttribute('open');
    expect(within(details).getByText('Margherita')).toBeInTheDocument();
    expect(within(details).getByText('3.00')).toBeInTheDocument();
    expect(within(details).getByText('Tiramisu')).toBeInTheDocument();
    expect(within(details).getByText('7.50')).toBeInTheDocument();
    expect(within(details).getByText('1.05')).toBeInTheDocument();
    expect(within(details).getByText('11.55')).toBeInTheDocument();
    expect(within(details).queryByText('Wine')).not.toBeInTheDocument();
  });

  it('has no explanation for a viewer who is not on any line', () => {
    render(<ExpenseItems expense={expense()} names={DINNER_NAMES} viewerId="u9" editHref="/e" />);
    expect(screen.queryByText('How your share was computed')).not.toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Items' })).toBeInTheDocument();
  });

  it('shows the mismatch notice with an Edit link when the items disagree with the saved split, and fixes nothing', () => {
    const saved = [
      { userId: 'u1', amount: 20 },
      { userId: 'u2', amount: 18.7 },
      { userId: 'u3', amount: 10.25 },
      { userId: 'u4', amount: 3.3 },
    ];
    render(
      <ExpenseItems
        expense={expense({ splits: saved })}
        names={DINNER_NAMES}
        viewerId="u3"
        editHref="/expenses/edit/e1"
      />,
    );
    expect(screen.getByText(MISMATCH)).toBeInTheDocument();
    const edit = screen.getByRole('link', { name: 'Edit' });
    expect(edit).toHaveAttribute('href', '/expenses/edit/e1');
    // The notice is not a live region: it is on the page, not an interruption.
    expect(screen.getByText(MISMATCH).closest('[aria-live],[role="alert"]')).toBeNull();
    // Numbers computed from untrusted items are not presented as the viewer's share.
    expect(screen.queryByText('How your share was computed')).not.toBeInTheDocument();
  });

  it('also flags items that no longer add up to the amount', () => {
    render(
      <ExpenseItems
        expense={expense({ amount: 60 })}
        names={DINNER_NAMES}
        viewerId="u3"
        editHref="/e"
      />,
    );
    expect(screen.getByText(MISMATCH)).toBeInTheDocument();
  });

  it('renders a person it cannot name as Someone', () => {
    render(
      <ExpenseItems
        expense={expense({
          items: [{ id: 'x', name: 'Mystery', amount: 52.25, userIds: ['u1', 'ghost'] }],
          itemExtras: [],
          splits: [
            { userId: 'u1', amount: 26.13 },
            { userId: 'ghost', amount: 26.12 },
          ],
        })}
        names={DINNER_NAMES}
        viewerId="u1"
        editHref="/e"
      />,
    );
    expect(screen.getByText('Someone')).toBeInTheDocument();
    expect(screen.queryByText(MISMATCH)).not.toBeInTheDocument();
  });

  it('renders nothing for an expense without items', () => {
    const { container } = render(
      <ExpenseItems
        expense={expense({ items: undefined, itemExtras: undefined })}
        names={DINNER_NAMES}
        viewerId="u1"
        editHref="/e"
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
