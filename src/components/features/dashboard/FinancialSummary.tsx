import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { formatCurrency } from '@/domain/formatters';
import { withBase } from '@/lib/href';

export interface FinancialSummaryProps {
  /** Sum of `balancesWithUser`: positive when others owe you, negative when you owe. Already converted to `currency`. */
  netBalance: number;
  /** `domain/dashboard.ts#totalSpent` output, already converted to `currency`. */
  totalSpent: number;
  /** `domain/dashboard.ts#openBalanceCount` output: people you have a non-zero balance with. */
  openBalanceCount: number;
  currency: string;
}

/**
 * Financial summary (plan B8b) — the two figures the legacy component
 * actually computed from real data (the second, since B14a, is people with an
 * open balance rather than a count of unsettled expenses). Everything else the legacy
 * `FinancialSummary` rendered (`compareWithLastMonth`, `activeEvents`,
 * `activeParticipants`, `highestExpense`, `mostExpensiveCategory`,
 * `avgPerDay`) was fed a hardcoded default by `page.tsx` and never reflected
 * real state (spec §6), so it is not ported.
 */
export function FinancialSummary({
  netBalance,
  totalSpent,
  openBalanceCount,
  currency,
}: FinancialSummaryProps) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <p className="text-sm font-medium text-muted-foreground">Financial summary</p>
      </CardHeader>
      <CardContent className="grid grid-cols-2 gap-4">
        {/* B21h: the answer people open the app for comes first, with the way to act on it. */}
        <div className="col-span-2 flex flex-wrap items-baseline justify-between gap-2">
          {Math.abs(netBalance) < 0.005 ? (
            <p className="text-3xl font-semibold text-foreground">You are all settled up</p>
          ) : (
            <>
              <p className="text-3xl font-semibold text-foreground">
                {netBalance > 0
                  ? `You are owed ${formatCurrency(netBalance, currency)}`
                  : `You owe ${formatCurrency(-netBalance, currency)}`}
              </p>
              <a
                href={withBase('/settlements/')}
                className="text-sm font-medium text-primary underline underline-offset-4"
              >
                Settle up
              </a>
            </>
          )}
        </div>
        <div>
          <p className="text-2xl font-semibold text-foreground">
            {formatCurrency(totalSpent, currency)}
          </p>
          <p className="text-sm text-muted-foreground">Total of expenses you are in</p>
        </div>
        <div>
          {/* Words, not a bare 0: nobody owed and nobody owing is good news, said as such (plan B14a). */}
          {openBalanceCount === 0 ? (
            <>
              <p className="text-2xl font-semibold text-foreground">All settled up</p>
              <p className="text-sm text-muted-foreground">No open balances</p>
            </>
          ) : (
            <>
              <p className="text-2xl font-semibold text-foreground">{openBalanceCount}</p>
              <p className="text-sm text-muted-foreground">
                {openBalanceCount === 1 ? 'Person' : 'People'} to settle up with
              </p>
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
