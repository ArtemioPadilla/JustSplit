import * as React from 'react';
import { formatCurrency, formatPercentage } from '@/domain/formatters';
import { ChartPanel } from './ChartPanel';

export interface CategoryBarItem {
  label: string;
  value: number;
  /** 0-100 share of the list's total; leave it out to show amounts only (e.g. who paid). */
  percentage?: number;
}

export interface CategoryBarsProps {
  title: string;
  items: readonly CategoryBarItem[];
  /** Display currency, formatting only (conversion happened upstream). */
  currency: string;
  /** Header of the first table column. */
  labelHeader?: string;
  /** Text under the title. Omitted: the largest-category sentence; `null`: none. */
  summary?: React.ReactNode;
  /** Shown instead of the bars when there are no items. */
  emptyText?: string;
}

/**
 * Horizontal, sorted bars (spec F9 §3). Plain HTML, not Recharts: each row states its label, amount and
 * percentage in text, the bar is decoration (`aria-hidden`, never the only encoding), and the rows stack so
 * 375px needs no horizontal scroll. Items are expected largest first (F9a's order).
 */
export function CategoryBars({
  title,
  items,
  currency,
  labelHeader = 'Category',
  summary,
  emptyText = 'No spending in this period.',
}: CategoryBarsProps) {
  const largest = items[0];
  const max = Math.max(...items.map((item) => item.value), 0);
  const withShare = items.every((item) => item.percentage !== undefined);
  const defaultSummary =
    largest && largest.percentage !== undefined
      ? `${largest.label} is your largest category: ${formatPercentage(largest.percentage)}`
      : undefined;
  return (
    <ChartPanel
      title={title}
      summary={summary === undefined ? defaultSummary : summary}
      table={{
        caption: `${title}, in ${currency}`,
        columns: withShare ? [labelHeader, 'Amount', 'Share'] : [labelHeader, 'Amount'],
        rows: items.map((item) => [
          item.label,
          formatCurrency(item.value, currency),
          ...(withShare ? [formatPercentage(item.percentage ?? 0)] : []),
        ]),
      }}
    >
      {items.length === 0 ? (
        <p className="rounded-md border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
          {emptyText}
        </p>
      ) : (
        <ul aria-label={title} className="flex flex-col gap-3">
          {items.map((item, index) => (
            <li key={`${index}-${item.label}`} className="flex flex-col gap-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
                <span className="font-medium text-foreground wrap-anywhere">{item.label}</span>
                <span className="text-muted-foreground tabular-nums">
                  <span>{formatCurrency(item.value, currency)}</span>
                  {item.percentage !== undefined && (
                    <span> · {formatPercentage(item.percentage)}</span>
                  )}
                </span>
              </div>
              <div aria-hidden="true" className="h-2 w-full rounded-full bg-muted">
                <div
                  className="h-2 rounded-full bg-chart-1"
                  style={{ width: `${max > 0 ? Math.max(2, (item.value / max) * 100) : 0}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </ChartPanel>
  );
}
