// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { markReminded, reminderKey } from '@/lib/reminder-cooldown';
import { restoreOnLine, setOnLine } from '@/tests/offline-helpers';

/**
 * `ShareSummaryDialog` (F1b, spec 2026-11-29 §3.2, §5, §6, §9). Behavior contracts:
 *   1. The preview is exactly the text that is sent, and its amounts are the rows' amounts.
 *   2. Without `navigator.share` the primary action is "Copy message"; a copy is announced ONCE,
 *      through the shared toast store (never a second live region).
 *   3. Offline or stale, the text says "as of <time>"; the dialog still opens and still works.
 *   4. The 7-day "You reminded <name> on <date>" line informs and never disables anything.
 */
const { notifySuccess, notifyError } = vi.hoisted(() => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
}));
vi.mock('@/stores/notifications', () => ({ notifySuccess, notifyError }));

const { ShareSummaryDialog } = await import('./ShareSummaryDialog');

// The dialog loads on first use (B19b): warm its chunk outside any test's own timeout.
beforeAll(async () => {
  await import('./ShareSummaryDialogImpl');
}, 60_000);

const NAMES = { u1: 'Ana', u2: 'Beto', u3: 'Carla' };
const UPDATED_AT = new Date(2026, 10, 29, 14, 5).getTime();

const SCOPE_PROPS = {
  kind: 'scope' as const,
  scopeKey: 'event:ev1',
  title: 'Lisbon trip',
  viewerId: 'u1',
  names: NAMES,
  currency: 'EUR',
  dataUpdatedAt: UPDATED_AT,
  stale: false,
  triggerLabel: 'Share summary',
  figures: {
    total: 1240,
    expenseCount: 18,
    suggestions: [
      { fromUser: 'u2', toUser: 'u1', amount: 112.5 },
      { fromUser: 'u3', toUser: 'u1', amount: 47.25 },
    ],
    balances: { u1: 159.75, u2: -112.5, u3: -47.25 },
    expenses: [{ description: 'Dinner', amount: 90, currency: 'EUR', paidBy: 'u1' }],
  },
};

const REMINDER_PROPS = {
  kind: 'reminder' as const,
  scopeKey: 'personal',
  title: 'Lisbon trip',
  viewerId: 'u1',
  names: NAMES,
  currency: 'EUR',
  dataUpdatedAt: UPDATED_AT,
  stale: false,
  pair: { fromUser: 'u2', toUser: 'u1', amount: 112.5 },
  triggerLabel: 'Remind',
  triggerAriaLabel: 'Remind Beto about 112.50 EUR',
};

async function open(name: string | RegExp) {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name }));
  const dialog = await screen.findByRole('dialog');
  return { user, dialog };
}

const preview = () => screen.getByRole('region', { name: 'Message preview' });

beforeEach(() => {
  Reflect.deleteProperty(navigator, 'share');
  window.print = vi.fn();
});

afterEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  restoreOnLine();
});

describe('ShareSummaryDialog — preview', () => {
  it('shows the message exactly as it will be sent, with the rows’ amounts and no URL', async () => {
    render(<ShareSummaryDialog {...SCOPE_PROPS} />);
    const { dialog } = await open('Share summary');
    expect(
      within(dialog).getByRole('heading', { name: 'Share Lisbon trip summary' }),
    ).toBeVisible();
    const text = preview().textContent ?? '';
    expect(text).toContain('Lisbon trip, settling up');
    expect(text).toContain('Beto → Ana: 112.50 EUR');
    expect(text).toContain('Carla → Ana: 47.25 EUR');
    expect(text).toContain('Balances: Ana +159.75 · Beto −112.50 · Carla −47.25');
    expect(text).not.toMatch(/https?:\/\/|www\./i);
    expect(preview()).toHaveAttribute('tabindex', '0');
  });

  it('states what the message exposes, and that JustSplit sends nothing', async () => {
    render(<ShareSummaryDialog {...SCOPE_PROPS} />);
    const { dialog } = await open('Share summary');
    expect(
      within(dialog).getByText('Anyone you send this to can read these names and amounts.'),
    ).toBeVisible();
    expect(within(dialog).getByText(/JustSplit sends nothing/i)).toBeVisible();
  });

  it('adds the expense lines only when "Include each expense" is on', async () => {
    render(<ShareSummaryDialog {...SCOPE_PROPS} />);
    const { user, dialog } = await open('Share summary');
    expect(preview().textContent).not.toContain('Dinner');
    await user.click(within(dialog).getByRole('switch', { name: 'Include each expense' }));
    expect(preview().textContent).toContain('• Dinner: 90.00 EUR, paid by Ana');
  });

  it('offers the tone choice for a reminder only, Friendly by default', async () => {
    render(<ShareSummaryDialog {...REMINDER_PROPS} />);
    const { user, dialog } = await open('Remind Beto about 112.50 EUR');
    expect(within(dialog).getByRole('radio', { name: 'Friendly' })).toBeChecked();
    expect(preview().textContent).toContain('Hi Beto!');
    await user.click(within(dialog).getByRole('radio', { name: 'Neutral' }));
    expect(preview().textContent).toContain('Lisbon trip: 112.50 EUR from Beto to Ana');
    expect(within(dialog).queryByRole('switch')).not.toBeInTheDocument();
  });

  it('never offers the payment-details toggle (F4 is not built)', async () => {
    render(<ShareSummaryDialog {...SCOPE_PROPS} />);
    const { dialog } = await open('Share summary');
    expect(within(dialog).queryByText(/payment details/i)).not.toBeInTheDocument();
  });

  it('writes "What I owe" as a note to the creditor', async () => {
    render(
      <ShareSummaryDialog
        {...REMINDER_PROPS}
        kind="owed"
        viewerId="u2"
        triggerLabel="Share what I owe"
        triggerAriaLabel="Share what I owe Ana: 112.50 EUR"
      />,
    );
    await open('Share what I owe Ana: 112.50 EUR');
    expect(preview().textContent).toContain('Lisbon trip: I owe you 112.50 EUR');
  });

  it('states a debt in its own currency, as the payment dialog records it (ADR 0021)', async () => {
    render(
      <ShareSummaryDialog
        {...REMINDER_PROPS}
        currency="USD"
        pair={{
          fromUser: 'u2',
          toUser: 'u1',
          amount: 13.4,
          native: { amount: 2000, currency: 'JPY' },
        }}
      />,
    );
    await open('Remind Beto about 112.50 EUR');
    expect(preview().textContent).toContain('2,000 JPY');
  });
});

describe('ShareSummaryDialog — editing', () => {
  it('sends the edited text verbatim', async () => {
    render(<ShareSummaryDialog {...SCOPE_PROPS} />);
    const { user, dialog } = await open('Share summary');
    await user.click(within(dialog).getByRole('button', { name: 'Edit message' }));
    const box = within(dialog).getByRole('textbox', { name: 'Message' });
    await user.clear(box);
    await user.type(box, 'Hello team');
    await user.click(within(dialog).getByRole('button', { name: 'Copy message' }));
    await waitFor(() => expect(notifySuccess).toHaveBeenCalled());
    expect(await navigator.clipboard.readText()).toBe('Hello team');
  });
});

describe('ShareSummaryDialog — sending', () => {
  it('without navigator.share the primary action is "Copy message", announced once', async () => {
    render(<ShareSummaryDialog {...SCOPE_PROPS} />);
    const { user, dialog } = await open('Share summary');
    expect(within(dialog).queryByRole('button', { name: 'Share…' })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Copy message' }));
    await waitFor(() => expect(notifySuccess).toHaveBeenCalledTimes(1));
    expect(notifySuccess).toHaveBeenCalledWith('Message copied');
    expect(await navigator.clipboard.readText()).toBe(preview().textContent);
    // The announcement is the toast store's; the dialog adds no live region of its own.
    expect(dialog.querySelector('[aria-live], [role="status"], [role="alert"]')).toBeNull();
  });

  it('with navigator.share the primary action is "Share…" and hands over title and text', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { configurable: true, value: share });
    render(<ShareSummaryDialog {...SCOPE_PROPS} />);
    const { user, dialog } = await open('Share summary');
    await user.click(within(dialog).getByRole('button', { name: 'Share…' }));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(share).toHaveBeenCalledWith({
      title: 'Lisbon trip',
      text: preview().textContent,
    });
    expect(notifySuccess).not.toHaveBeenCalled();
  });

  it('says so, plainly, when the copy fails', async () => {
    render(<ShareSummaryDialog {...SCOPE_PROPS} />);
    const { user, dialog } = await open('Share summary');
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    await user.click(within(dialog).getByRole('button', { name: 'Copy message' }));
    await waitFor(() => expect(notifyError).toHaveBeenCalledTimes(1));
    expect(notifySuccess).not.toHaveBeenCalled();
  });
});

describe('ShareSummaryDialog — offline and stale', () => {
  it('opens offline from the cache and says "as of <time>", still allowing the share', async () => {
    setOnLine(false);
    render(<ShareSummaryDialog {...SCOPE_PROPS} />);
    const { dialog } = await open('Share summary');
    expect(preview().textContent).toMatch(/settling up \(as of \d{1,2}[:.]\d{2}/);
    expect(preview().textContent).not.toMatch(/Nov/);
    expect(within(dialog).getByText(/\(offline\)/)).toBeVisible();
    const copy = within(dialog).getByRole('button', { name: 'Copy message' });
    expect(copy).not.toHaveAttribute('aria-disabled');
    expect(copy).not.toBeDisabled();
  });

  it('says "as of <time>" for stale data even when online', async () => {
    render(<ShareSummaryDialog {...SCOPE_PROPS} stale />);
    await open('Share summary');
    expect(preview().textContent).toMatch(/settling up \(as of \d{1,2}[:.]\d{2}/);
  });

  it('says "as of <date>" for fresh data', async () => {
    render(<ShareSummaryDialog {...SCOPE_PROPS} />);
    await open('Share summary');
    expect(preview().textContent).toMatch(/settling up \(as of 29 Nov 2026\)|as of Nov 29, 2026/);
  });

  it('adds the partial-view line when the viewer sees only part of the data', async () => {
    render(<ShareSummaryDialog {...SCOPE_PROPS} partial />);
    await open('Share summary');
    expect(preview().textContent).toContain('Based on the expenses shared with me.');
  });
});

describe('ShareSummaryDialog — reminder cool-down', () => {
  it('shows "You reminded Beto on <date>" within 7 days and never disables anything', async () => {
    markReminded('personal', 'u2', new Date());
    render(<ShareSummaryDialog {...REMINDER_PROPS} />);
    const { dialog } = await open('Remind Beto about 112.50 EUR');
    expect(within(dialog).getByText(/^You reminded Beto on /)).toBeVisible();
    const send = within(dialog).getByRole('button', { name: 'Copy message' });
    expect(send).not.toHaveAttribute('aria-disabled');
    expect(send).not.toBeDisabled();
  });

  it('shows no line before a reminder was sent from this device', async () => {
    render(<ShareSummaryDialog {...REMINDER_PROPS} />);
    const { dialog } = await open('Remind Beto about 112.50 EUR');
    expect(within(dialog).queryByText(/You reminded/)).not.toBeInTheDocument();
  });

  it('records the reminder as a date only once it is shared, and shows the line next time', async () => {
    render(<ShareSummaryDialog {...REMINDER_PROPS} />);
    const { user, dialog } = await open('Remind Beto about 112.50 EUR');
    await user.click(within(dialog).getByRole('button', { name: 'Copy message' }));
    await waitFor(() => expect(notifySuccess).toHaveBeenCalled());
    expect(localStorage.getItem(reminderKey('personal', 'u2'))).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(await within(dialog).findByText(/^You reminded Beto on /)).toBeVisible();
  });

  it('does not record anything for a scope summary or a "what I owe" note', async () => {
    render(<ShareSummaryDialog {...SCOPE_PROPS} />);
    const { user, dialog } = await open('Share summary');
    await user.click(within(dialog).getByRole('button', { name: 'Copy message' }));
    await waitFor(() => expect(notifySuccess).toHaveBeenCalled());
    expect(localStorage.length).toBe(0);
  });
});

describe('ShareSummaryDialog — print view', () => {
  it('renders tagged headings and a table with header cells for the summary only', async () => {
    render(<ShareSummaryDialog {...SCOPE_PROPS} />);
    await open('Share summary');
    const print = document.querySelector<HTMLElement>('[data-print-summary]');
    expect(print).not.toBeNull();
    const view = within(print as HTMLElement);
    expect(view.getByRole('heading', { level: 1, name: 'Lisbon trip, settling up' })).toBeDefined();
    const tables = print!.querySelectorAll('table');
    expect(tables.length).toBe(2);
    expect(print!.querySelectorAll('th[scope="col"]').length).toBeGreaterThanOrEqual(5);
    expect(print!.querySelectorAll('th[scope="row"]').length).toBeGreaterThanOrEqual(5);
    expect(print!.textContent).toContain('112.50 EUR');
    expect(print!.textContent).toContain('Shared from JustSplit');
    expect(print!.textContent).not.toMatch(/https?:\/\//);
  });

  it('"Print / Save as PDF" calls window.print', async () => {
    render(<ShareSummaryDialog {...SCOPE_PROPS} />);
    const { user, dialog } = await open('Share summary');
    await user.click(within(dialog).getByRole('button', { name: 'Print / Save as PDF' }));
    expect(window.print).toHaveBeenCalledTimes(1);
  });
});

describe('ShareSummaryDialog — print listener lifecycle', () => {
  it('leaves no afterprint listener behind when it unmounts before the event fires', async () => {
    const added: EventListenerOrEventListenerObject[] = [];
    const removed: EventListenerOrEventListenerObject[] = [];
    const add = vi.spyOn(window, 'addEventListener').mockImplementation((type, listener) => {
      if (type === 'afterprint') added.push(listener as EventListenerOrEventListenerObject);
    });
    const remove = vi.spyOn(window, 'removeEventListener').mockImplementation((type, listener) => {
      if (type === 'afterprint') removed.push(listener as EventListenerOrEventListenerObject);
    });
    try {
      const view = render(<ShareSummaryDialog {...SCOPE_PROPS} />);
      const { user, dialog } = await open('Share summary');
      await user.click(within(dialog).getByRole('button', { name: 'Print / Save as PDF' }));
      expect(added.length).toBe(1);
      view.unmount();
      for (const listener of added) expect(removed).toContain(listener);
      expect(document.documentElement).not.toHaveAttribute('data-printing-summary');
    } finally {
      add.mockRestore();
      remove.mockRestore();
    }
  });
});

describe('ShareSummaryDialog — a real dialog', () => {
  it('moves focus into the dialog and returns it to the trigger on Cancel', async () => {
    render(<ShareSummaryDialog {...SCOPE_PROPS} />);
    const { user, dialog } = await open('Share summary');
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Share summary' })).toHaveFocus(),
    );
  });
});
