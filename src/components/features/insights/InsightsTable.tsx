export interface InsightsTableData {
  caption: string;
  columns: readonly string[];
  /** The first cell of each row is its row header; the rest are data. */
  rows: readonly (readonly (string | number)[])[];
}

/**
 * The accessible source of truth for every insights chart (spec F9 §6): a real `<table>` with a `<caption>` and
 * scoped headers, inside a labelled, keyboard-focusable scroll region so a wide table scrolls inside itself and the
 * page never scrolls horizontally at 375px (axe `scrollable-region-focusable`; the live smoke's overflow check).
 */
export function InsightsTable({
  caption,
  columns,
  rows,
  label,
}: InsightsTableData & { label: string }) {
  return (
    <div
      role="region"
      aria-label={label}
      // A scrollable region must be keyboard-reachable (axe scrollable-region-focusable); this is the rule's own
      // documented exception, and the same precedent as the currency ticker's viewport.
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      className="max-w-full overflow-x-auto rounded-md border border-border focus-visible:outline-2 focus-visible:outline-ring"
    >
      <table className="w-full min-w-max text-sm">
        <caption className="px-3 py-2 text-left text-xs text-muted-foreground">{caption}</caption>
        <thead>
          <tr className="border-b border-border">
            {columns.map((column) => (
              <th
                key={column}
                scope="col"
                className="px-3 py-2 text-left font-medium text-muted-foreground"
              >
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={`${rowIndex}-${row[0]}`} className="border-b border-border last:border-b-0">
              {row.map((cell, index) =>
                index === 0 ? (
                  <th key={index} scope="row" className="px-3 py-2 text-left font-normal">
                    {cell}
                  </th>
                ) : (
                  <td key={index} className="px-3 py-2 tabular-nums">
                    {cell}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
