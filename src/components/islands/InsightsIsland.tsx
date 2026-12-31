import * as React from 'react';
import { useStore } from '@nanostores/react';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/ui/error-state';
import { Skeleton } from '@/components/ui/skeleton';
import { CategoryBars } from '@/components/features/insights/CategoryBars';
import { ChartPanel } from '@/components/features/insights/ChartPanel';
import { formatCurrency, formatDate } from '@/domain/formatters';
import { formatCalendarDate, parseCalendarDate } from '@/domain/dates';
import { fromDisplayConversion } from '@/domain/insights';
import {
  INSIGHTS_PERIODS,
  ratesAsOf,
  summarizeInsights,
  type InsightsMeasure,
  type InsightsPeriod,
  type InsightsScope,
  type InsightsSummary,
} from '@/domain/insights-view';
import { useDisplayConversion } from '@/lib/currency/useDisplayConversion';
import { useEvents } from '@/lib/data/hooks/useEvents';
import { useExpenses } from '@/lib/data/hooks/useExpenses';
import { useGroups } from '@/lib/data/hooks/useGroups';
import { useProfiles } from '@/lib/data/hooks/useProfiles';
import { $user } from '@/stores/auth';
import { $preferredCurrency, $rateCache } from '@/stores/preferences';
import AuthGate from './AuthGate';
import AuthIsland from './AuthIsland';
import ErrorBoundary from './ErrorBoundary';
import SlowLoadHint from './SlowLoadHint';
import StaleDataNotice from './StaleDataNotice';
import { amountText } from '@/domain/currency';

// Recharts stays out of the page's static graph (B8a; `check:charts-bundle` asserts it on the build).
const InsightsBarChart = React.lazy(
  () => import('@/components/features/insights/InsightsBarChart.lazy'),
);

const SELECT_CLASS =
  'h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring';

/**
 * `/insights`'s route island (F9b, spec F9 §3): "what did this cost ME?". `ErrorBoundary > AuthIsland > AuthGate >
 * Content`, the same composition as the other route islands; the `<h1>` lives outside the gated subtree so axe's
 * `page-has-heading-one` passes in every auth state.
 *
 * A pure read over rows the viewer can already see, through the existing hooks (expenses, events, groups) and the
 * B16 rate cache: no write, no new query, no schema. Every figure is F9a's (`insights.ts`) via `summarizeInsights`.
 * Offline it renders from the cache and says so, with the rates' "as of" date. Neutral by design (spec §7): no red
 * or green, no judgement words, no per-member comparison; "Paid by" is the funding view only.
 */
export default function InsightsIsland() {
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-10">
      <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">
        Insights
      </h1>
      <ErrorBoundary name="InsightsIsland">
        <AuthIsland>
          <AuthGate>
            <InsightsContent />
          </AuthGate>
        </AuthIsland>
      </ErrorBoundary>
    </div>
  );
}

const RETRY_HINT =
  'Please try again in a moment. If this keeps happening, you can report it with the "Report an issue" button.';

const ALL_SCOPE = 'all';

function parseScope(value: string): InsightsScope {
  if (value.startsWith('group:')) return { kind: 'group', id: value.slice('group:'.length) };
  if (value.startsWith('event:')) return { kind: 'event', id: value.slice('event:'.length) };
  return { kind: 'all' };
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function InsightsContent() {
  const user = useStore($user);
  const uid = user?.uid ?? '';
  const currency = useStore($preferredCurrency);
  const rateCache = useStore($rateCache);

  const [period, setPeriod] = React.useState<InsightsPeriod>('this-month');
  const [scopeValue, setScopeValue] = React.useState<string>(ALL_SCOPE);
  const [measure, setMeasure] = React.useState<InsightsMeasure>('share');

  const expensesQuery = useExpenses(uid || undefined);
  const eventsQuery = useEvents(uid || undefined);
  const groupsQuery = useGroups(uid || undefined);

  // Memoized, not a bare `?? []`: a fresh array each render would defeat the memos below.
  const expenses = React.useMemo(() => expensesQuery.data ?? [], [expensesQuery.data]);
  const events = React.useMemo(() => eventsQuery.data ?? [], [eventsQuery.data]);
  const groups = React.useMemo(() => groupsQuery.data ?? [], [groupsQuery.data]);

  const currencies = React.useMemo(() => expenses.map((e) => e.currency), [expenses]);
  const conversion = useDisplayConversion(currencies);
  const { ready, approximate } = conversion;
  // Honours `unavailable` (ADR 0021): a currency with no rate is "no rate", never summed at 1:1.
  const insightConvert = React.useMemo(
    () =>
      fromDisplayConversion({
        convert: conversion.convert,
        unavailable: conversion.unavailable ?? [],
      }),
    [conversion.convert, conversion.unavailable],
  );

  // A scope whose group or event is gone (deleted, left) quietly reads as "All".
  const scope = React.useMemo<InsightsScope>(() => {
    const parsed = parseScope(scopeValue);
    if (parsed.kind === 'group' && !groups.some((g) => g.id === parsed.id)) return { kind: 'all' };
    if (parsed.kind === 'event' && !events.some((e) => e.id === parsed.id)) return { kind: 'all' };
    return parsed;
  }, [scopeValue, groups, events]);

  const summary = React.useMemo<InsightsSummary | null>(
    () =>
      ready && expensesQuery.data !== undefined
        ? summarizeInsights({
            expenses,
            events,
            uid,
            convert: insightConvert,
            period,
            scope,
            measure,
          })
        : null,
    [ready, expensesQuery.data, expenses, events, uid, insightConvert, period, scope, measure],
  );

  // Names for "Paid by" only (funding view); the ids are the payers the summary lists.
  const payerIds = React.useMemo(() => summary?.paidBy?.map((p) => p.userId) ?? [], [summary]);
  const profilesQuery = useProfiles(payerIds);
  const names = React.useMemo(() => {
    const map: Record<string, string> = {};
    for (const row of profilesQuery.data ?? []) map[row.id] = row.name ?? 'Unknown';
    return map;
  }, [profilesQuery.data]);

  const isError = Boolean(expensesQuery.isError || eventsQuery.isError || groupsQuery.isError);
  const isStale = Boolean(expensesQuery.isStale || eventsQuery.isStale || groupsQuery.isStale);
  const isRetrying = Boolean(
    expensesQuery.isRetrying || eventsQuery.isRetrying || groupsQuery.isRetrying,
  );

  if (isError) {
    return (
      <ErrorState
        title="Something went wrong loading your insights"
        hint={RETRY_HINT}
        action={
          <Button
            type="button"
            disabled={isRetrying}
            aria-busy={isRetrying}
            onClick={() => {
              expensesQuery.refetch();
              eventsQuery.refetch();
              groupsQuery.refetch();
            }}
          >
            Retry
          </Button>
        }
      />
    );
  }

  if (expensesQuery.data === undefined) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-48 w-full" />
        <SlowLoadHint />
      </div>
    );
  }

  const asOf = ratesAsOf(rateCache, currencies, currency);
  const hasForeign = currencies.some((code) => code !== currency);
  const money = (amount: number) => formatCurrency(amount, currency);
  const measureLabel = measure === 'share' ? 'my share' : 'total spent';

  return (
    <div className="flex flex-col gap-6">
      {isStale && <StaleDataNotice />}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label htmlFor="insights-period" className="text-sm font-medium text-foreground">
            Period
          </label>
          <select
            id="insights-period"
            className={SELECT_CLASS}
            value={period}
            onChange={(event) => setPeriod(event.target.value as InsightsPeriod)}
          >
            {INSIGHTS_PERIODS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="insights-scope" className="text-sm font-medium text-foreground">
            Scope
          </label>
          <select
            id="insights-scope"
            className={SELECT_CLASS}
            value={scopeValue}
            onChange={(event) => setScopeValue(event.target.value)}
          >
            <option value={ALL_SCOPE}>All groups and events</option>
            {groups.map((group) => (
              <option key={`group:${group.id}`} value={`group:${group.id}`}>
                {group.name}
              </option>
            ))}
            {events.map((event) => (
              <option key={`event:${event.id}`} value={`event:${event.id}`}>
                {event.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div role="group" aria-label="Measure" className="flex flex-wrap gap-2">
        {(
          [
            ['share', 'My share'],
            ['total', 'Total spent'],
          ] as const
        ).map(([value, label]) => (
          <Button
            key={value}
            type="button"
            size="sm"
            variant={measure === value ? 'default' : 'outline'}
            aria-pressed={measure === value}
            onClick={() => setMeasure(value)}
          >
            {label}
          </Button>
        ))}
      </div>

      {summary === null ? (
        <div className="flex flex-col gap-4" aria-busy="true">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : (
        <>
          {/* Polite and single: a change of period, scope or measure announces the new headline once. */}
          <p
            role="status"
            aria-live="polite"
            className="text-xl font-semibold text-foreground wrap-anywhere"
          >
            {`My share: ${money(summary.myShare)} · Total spent in these groups: ${money(summary.totalSpent)}`}
          </p>

          <div className="flex flex-col gap-1 text-xs text-muted-foreground">
            <p>
              My share is the part of each expense assigned to you. Expenses shared with you only.
              Settlements are not spending: they move money between people.
            </p>
            {hasForeign ? (
              <p>
                {asOf !== null
                  ? `Amounts in other currencies are converted to ${currency} at rates as of ${formatDate(formatCalendarDate(new Date(asOf)))}.`
                  : `Amounts in other currencies are converted to ${currency} at approximate rates.`}
                {approximate && asOf !== null ? ' Some rates are approximate.' : ''}
              </p>
            ) : (
              <p>All amounts are in {currency}.</p>
            )}
          </div>

          {summary.missingRate.length > 0 && (
            <div className="rounded-md border border-border bg-muted px-3 py-2 text-sm text-foreground">
              <p>
                {summary.missingRate.length === 1
                  ? '1 expense without an exchange rate is not included:'
                  : `${summary.missingRate.length} expenses without an exchange rate are not included:`}
              </p>
              <ul className="mt-1 list-disc pl-5 text-muted-foreground">
                {summary.missingRate.map((expense) => (
                  <li key={expense.id} className="wrap-anywhere">
                    {expense.description} ({expense.currency}{' '}
                    {amountText(expense.amount, expense.currency)})
                  </li>
                ))}
              </ul>
            </div>
          )}

          <CategoryBars
            title="By category"
            currency={currency}
            items={summary.categories.map((c) => ({
              label: capitalize(c.category),
              value: c.total,
              percentage: c.percentage,
            }))}
          />

          <ChartPanel
            title="Monthly trend"
            table={{
              caption: `Monthly ${measureLabel} over the last 12 months, in ${currency}`,
              columns: ['Month', 'Amount'],
              rows: summary.months.map((m) => [m.month, money(m.total)]),
            }}
          >
            <React.Suspense fallback={<Skeleton className="h-72 w-full" aria-hidden="true" />}>
              <InsightsBarChart
                data={summary.months.map((m) => ({ label: m.month, amount: m.total }))}
                ariaLabel={`Monthly ${measureLabel}, last 12 months, in ${currency}`}
              />
            </React.Suspense>
          </ChartPanel>

          {summary.trip && summary.trip.days.length > 0 && (
            <ChartPanel
              title="Spend per day"
              summary={
                <>
                  Whole-trip cost per person per day: {money(summary.trip.perPersonPerDay)}.
                  {summary.trip.outsideRange.length > 0 &&
                    ` ${summary.trip.outsideRange.length} ${summary.trip.outsideRange.length === 1 ? 'expense is' : 'expenses are'} dated outside the trip's days and not in this chart.`}
                </>
              }
              table={{
                caption: `Trip cost per day, whole amounts, in ${currency}`,
                columns: ['Day', 'Total', 'Per person'],
                rows: summary.trip.days.map((day) => [
                  formatDate(day.date),
                  money(day.total),
                  money(day.perPerson),
                ]),
              }}
            >
              <React.Suspense fallback={<Skeleton className="h-72 w-full" aria-hidden="true" />}>
                <InsightsBarChart
                  data={summary.trip.days.map((day) => ({
                    label: parseCalendarDate(day.date).toLocaleDateString('en-US', {
                      month: 'short',
                      day: 'numeric',
                    }),
                    amount: day.total,
                  }))}
                  ariaLabel={`Trip cost per day, in ${currency}`}
                />
              </React.Suspense>
            </ChartPanel>
          )}

          {summary.paidBy && summary.paidBy.length > 0 && (
            <CategoryBars
              title="Paid by"
              labelHeader="Paid by"
              currency={currency}
              summary="Who fronted the money for these expenses: funding, not use."
              items={summary.paidBy.map((payer) => ({
                label: names[payer.userId] ?? 'Unknown',
                value: payer.total,
              }))}
            />
          )}
        </>
      )}
    </div>
  );
}
