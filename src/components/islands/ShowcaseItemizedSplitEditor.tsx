import * as React from 'react';
import {
  DINNER_EXTRAS,
  DINNER_ITEMS,
  DINNER_NAMES,
  DINNER_TOTAL,
} from '@/components/features/expenses/itemized-fixtures';
import type { ItemizedResult } from '@/components/features/expenses/itemized-shared';
import ErrorBoundary from './ErrorBoundary';

/**
 * /showcase-only wrapper for `ItemizedSplitEditor` (F5b): the fictional friends-dinner fixture (a shared pizza,
 * wine for two, one dessert, 10 % service shared in proportion). Change the receipt total to see the non-blocking
 * mismatch message and "Split the difference equally". The editor loads on first render, as it does in the form.
 */
const ItemizedSplitEditor = React.lazy(() =>
  import('@/components/features/expenses/ItemizedSplitEditor').then((m) => ({
    default: m.ItemizedSplitEditor,
  })),
);

const PARTICIPANTS = Object.keys(DINNER_NAMES);

export default function ShowcaseItemizedSplitEditor() {
  const [total, setTotal] = React.useState(String(DINNER_TOTAL));
  const [result, setResult] = React.useState<ItemizedResult | null>(null);
  const receiptTotal = Number(total) > 0 ? Number(total) : null;
  return (
    <ErrorBoundary name="ShowcaseItemizedSplitEditor">
      <div className="flex flex-col gap-4">
        <div className="flex max-w-xs flex-col gap-1">
          <label htmlFor="showcase-itemized-total" className="text-sm font-medium text-foreground">
            Receipt total
          </label>
          <input
            id="showcase-itemized-total"
            inputMode="decimal"
            value={total}
            onChange={(e) => setTotal(e.target.value)}
            className="h-10 rounded-md border border-input bg-background px-3 py-2 text-sm tabular-nums"
          />
        </div>
        <React.Suspense fallback={<p className="text-sm text-muted-foreground">Loading…</p>}>
          <ItemizedSplitEditor
            participantIds={PARTICIPANTS}
            names={DINNER_NAMES}
            currency="USD"
            payerId="u1"
            receiptTotal={receiptTotal}
            initialItems={DINNER_ITEMS}
            initialExtras={DINNER_EXTRAS}
            onResult={setResult}
          />
        </React.Suspense>
        <p className="text-sm text-muted-foreground">
          {result === null
            ? ''
            : result.ok
              ? 'Ready to save: the split is exact.'
              : `Save would be blocked: ${result.reason}`}
        </p>
      </div>
    </ErrorBoundary>
  );
}
