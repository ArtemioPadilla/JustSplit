// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { FinancialSummary } from './FinancialSummary';

/**
 * Ported from the legacy `Dashboard/__tests__/FinancialSummary.test.tsx`
 * (plan B8b), but only the two real figures survive: `totalSpent` and
 * `unsettledCount` (`src/domain/dashboard.ts`, this issue), the latter replaced in B14a by `openBalanceCount` (ADR 0014: no per-expense settled flag exists to count). Dropped: every
 * assertion about "Period Summary"/"Balance Situation"/"Your Insights"
 * blocks, `compareWithLastMonth`, `activeEvents`/`activeParticipants`,
 * `highestExpense`, `mostExpensiveCategory`, `avgPerDay` — `page.tsx` fed all
 * of those a hardcoded default and the legacy component never computed them
 * from real data (spec §6, plan B8b decision).
 */
describe('FinancialSummary', () => {
  it('renders the total spent in the display currency', () => {
    render(
      <FinancialSummary netBalance={0} totalSpent={1250.75} openBalanceCount={3} currency="USD" />,
    );
    expect(screen.getByText('$1,250.75')).toBeInTheDocument();
  });

  it('renders how many people you have an open balance with', () => {
    render(<FinancialSummary netBalance={0} totalSpent={0} openBalanceCount={3} currency="USD" />);
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getByText('People to settle up with')).toBeInTheDocument();
    expect(screen.queryByText(/unsettled/i)).not.toBeInTheDocument();
  });

  it('is singular for one person', () => {
    render(<FinancialSummary netBalance={0} totalSpent={0} openBalanceCount={1} currency="USD" />);
    expect(screen.getByText('1')).toBeInTheDocument();
    expect(screen.getByText('Person to settle up with')).toBeInTheDocument();
  });

  it('says "All settled up" rather than a bare 0 when nobody is owed or owes', () => {
    render(<FinancialSummary netBalance={0} totalSpent={0} openBalanceCount={0} currency="USD" />);
    expect(screen.getByText('All settled up')).toBeInTheDocument();
    expect(screen.getByText('No open balances')).toBeInTheDocument();
  });

  it('renders zero state without crashing when there is no spend yet', () => {
    render(<FinancialSummary netBalance={0} totalSpent={0} openBalanceCount={0} currency="USD" />);
    expect(screen.getByText('$0.00')).toBeInTheDocument();
  });

  // B21h behaviour contract: the first thing the dashboard says is who owes whom, with a way to act on it.
  it('leads with what you are owed, linking to settlements', () => {
    render(
      <FinancialSummary
        netBalance={91.75}
        totalSpent={183.5}
        openBalanceCount={1}
        currency="USD"
      />,
    );
    expect(screen.getByText('You are owed $91.75')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /settle up/i })).toHaveAttribute(
      'href',
      expect.stringContaining('/settlements/'),
    );
  });

  it('says what you owe when the net balance is negative', () => {
    render(
      <FinancialSummary netBalance={-20} totalSpent={0} openBalanceCount={1} currency="USD" />,
    );
    expect(screen.getByText('You owe $20.00')).toBeInTheDocument();
  });

  it('says you are settled up when the net balance is zero', () => {
    render(<FinancialSummary netBalance={0} totalSpent={10} openBalanceCount={0} currency="USD" />);
    expect(screen.getByText('You are all settled up')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /settle up/i })).not.toBeInTheDocument();
  });

  it("labels the total as everyone's spend, not your share", () => {
    render(<FinancialSummary netBalance={0} totalSpent={10} openBalanceCount={0} currency="USD" />);
    expect(screen.getByText('Total of expenses you are in')).toBeInTheDocument();
  });
});
