import * as React from 'react';
import { Button } from '@/components/ui/button';
import { InsightsTable, type InsightsTableData } from './InsightsTable';

export interface ChartPanelProps {
  title: string;
  /** Visible, neutral text summary of the chart ("Food is your largest category: 34%"). */
  summary?: React.ReactNode;
  table: InsightsTableData;
  /** The chart itself; swapped for the table by the "Show as table" toggle. */
  children: React.ReactNode;
}

/**
 * A titled chart with its "Show as table" toggle (spec F9 §6). The toggle keeps one fixed name and exposes its
 * state with `aria-pressed`, and is described by the panel's heading so several panels on a page are told apart.
 * Lives outside the lazy Recharts chunk, so the table is available even if the chart chunk never loads.
 */
export function ChartPanel({ title, summary, table, children }: ChartPanelProps) {
  const headingId = React.useId();
  const [showTable, setShowTable] = React.useState(false);
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={headingId} className="text-base font-semibold text-foreground">
          {title}
        </h2>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-pressed={showTable}
          aria-describedby={headingId}
          onClick={() => setShowTable((value) => !value)}
        >
          Show as table
        </Button>
      </div>
      {summary && <p className="text-sm text-muted-foreground">{summary}</p>}
      {showTable ? <InsightsTable {...table} label={`${title} table`} /> : children}
    </section>
  );
}
