import { CategoryBars } from '@/components/features/insights/CategoryBars';
import { ShareStat } from '@/components/features/insights/ShareStat';
import ErrorBoundary from './ErrorBoundary';

// Obviously fictional fixtures (CLAUDE.md quality bar): sample categories and a sample share, no real people.
const CATEGORIES = [
  { label: 'Food', value: 412.3, percentage: 48 },
  { label: 'Transport', value: 206.15, percentage: 24 },
  { label: 'Lodging', value: 155, percentage: 18 },
  { label: 'Entertainment', value: 85.8, percentage: 10 },
];

/**
 * /showcase-only wrapper (F9b): the two reusable insights widgets over fixtures, one hydration boundary like
 * `ShowcaseDashboardCharts`. `ShareStat` sits in its own `<dl>` as it does beside a total on the detail pages.
 */
export default function ShowcaseInsights() {
  return (
    <ErrorBoundary name="ShowcaseInsights">
      <div className="flex flex-col gap-6">
        <dl className="flex flex-wrap items-end gap-x-10 gap-y-2">
          <div>
            <dt className="text-sm text-muted-foreground">Total</dt>
            <dd className="text-2xl font-semibold text-foreground">USD 1,718.50</dd>
          </div>
          <ShareStat value="USD 859.25" />
          <ShareStat value="USD 120.00" hint="2 expenses without an exchange rate not included" />
        </dl>
        <CategoryBars title="Sample share by category" items={CATEGORIES} currency="USD" />
      </div>
    </ErrorBoundary>
  );
}
