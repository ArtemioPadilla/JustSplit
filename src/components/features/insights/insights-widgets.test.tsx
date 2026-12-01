// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CategoryBars } from './CategoryBars';
import { ChartPanel } from './ChartPanel';
import { ShareStat } from './ShareStat';

/**
 * F9b widgets. The table is the accessible source of truth for every chart (spec F9 §6): a caption, column and row
 * headers, and a keyboard-focusable labelled scroll region so a wide table never scrolls the page at 375px.
 */
const TABLE = {
  caption: 'Share by month in USD',
  columns: ['Month', 'Amount'],
  rows: [
    ['Oct 2026', '$100.00'],
    ['Nov 2026', '$250.00'],
  ],
};

describe('ChartPanel', () => {
  it('shows the chart first, with a labelled "Show as table" toggle that is not pressed', () => {
    render(
      <ChartPanel title="Monthly trend" summary="A summary." table={TABLE}>
        <div data-testid="chart" />
      </ChartPanel>,
    );
    expect(screen.getByRole('heading', { level: 2, name: 'Monthly trend' })).toBeInTheDocument();
    expect(screen.getByTestId('chart')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show as table' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('swaps the chart for the table with the same numbers, and back', async () => {
    render(
      <ChartPanel title="Monthly trend" summary="A summary." table={TABLE}>
        <div data-testid="chart" />
      </ChartPanel>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Show as table' }));

    expect(screen.queryByTestId('chart')).not.toBeInTheDocument();
    const table = screen.getByRole('table', { name: 'Share by month in USD' });
    expect(table.querySelector('caption')).toHaveTextContent('Share by month in USD');
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((h) => [h.textContent, h.getAttribute('scope')]),
    ).toEqual([
      ['Month', 'col'],
      ['Amount', 'col'],
    ]);
    const rowHeaders = within(table).getAllByRole('rowheader');
    expect(rowHeaders.map((h) => [h.textContent, h.getAttribute('scope')])).toEqual([
      ['Oct 2026', 'row'],
      ['Nov 2026', 'row'],
    ]);
    expect(within(table).getByText('$250.00')).toBeInTheDocument();

    // One fixed name with aria-pressed (not a name that flips AND a pressed state, which reads twice).
    const toggle = screen.getByRole('button', { name: 'Show as table' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('chart')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('puts the table in a keyboard-focusable, labelled scroll region (axe scrollable-region-focusable)', async () => {
    render(
      <ChartPanel title="Monthly trend" summary="A summary." table={TABLE}>
        <div />
      </ChartPanel>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Show as table' }));
    const region = screen.getByRole('region', { name: /monthly trend.*table/i });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(region.className).toMatch(/overflow-x-auto/);
    expect(region).toContainElement(screen.getByRole('table'));
  });

  it('gives each panel its own toggle name context so two panels do not clash', () => {
    render(
      <>
        <ChartPanel title="Monthly trend" summary="s" table={TABLE}>
          <div />
        </ChartPanel>
        <ChartPanel title="Trip days" summary="s" table={TABLE}>
          <div />
        </ChartPanel>
      </>,
    );
    const toggles = screen.getAllByRole('button', { name: /show as table/i });
    expect(toggles).toHaveLength(2);
    expect(toggles[0]).toHaveAccessibleDescription('Monthly trend');
    expect(toggles[1]).toHaveAccessibleDescription('Trip days');
  });
});

describe('CategoryBars', () => {
  const ITEMS = [
    { label: 'Food', value: 340, percentage: 34 },
    { label: 'Transport', value: 160, percentage: 16 },
  ];

  it('labels every bar with its category, amount and percentage in text (colour is never the only cue)', () => {
    render(<CategoryBars title="By category" items={ITEMS} currency="USD" />);
    const list = screen.getByRole('list', { name: 'By category' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('Food');
    expect(rows[0]).toHaveTextContent('$340.00');
    expect(rows[0]).toHaveTextContent('34%');
  });

  it('states the largest category in a neutral sentence', () => {
    render(<CategoryBars title="By category" items={ITEMS} currency="USD" />);
    expect(screen.getByText('Food is your largest category: 34%')).toBeInTheDocument();
  });

  it('toggles to a table carrying the same numbers', async () => {
    render(<CategoryBars title="By category" items={ITEMS} currency="USD" />);
    await userEvent.click(screen.getByRole('button', { name: 'Show as table' }));
    const table = screen.getByRole('table');
    expect(within(table).getByText('Food')).toBeInTheDocument();
    expect(within(table).getByText('$340.00')).toBeInTheDocument();
    expect(within(table).getByText('34%')).toBeInTheDocument();
    expect(table.querySelector('caption')).toHaveTextContent(/by category/i);
  });

  it('says so when there is nothing to show instead of drawing empty bars', () => {
    render(<CategoryBars title="By category" items={[]} currency="USD" />);
    expect(screen.getByText(/no spending in this period/i)).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });
});

describe('ShareStat', () => {
  it('renders a "Your share" term and its value for a description list', () => {
    render(
      <dl>
        <ShareStat value="USD 412.30" />
      </dl>,
    );
    expect(screen.getByText('Your share').tagName).toBe('DT');
    expect(screen.getByText('USD 412.30').tagName).toBe('DD');
  });

  it('can carry a quiet hint, e.g. the number of expenses left out for want of a rate', () => {
    render(
      <dl>
        <ShareStat value="USD 10.00" hint="2 expenses without a rate are not included" />
      </dl>,
    );
    expect(screen.getByText(/2 expenses without a rate/)).toBeInTheDocument();
  });
});
