import * as React from 'react';

export interface ShareStatProps {
  /** Already formatted (or a Skeleton while rates resolve), so it sits beside the page's own total. */
  value: React.ReactNode;
  label?: string;
  /** Quiet note, e.g. how many expenses are left out for want of a rate. */
  hint?: React.ReactNode;
}

/**
 * The compact "Your share" stat beside an event's or group's total (F9b, spec F9 §3). One `<dt>`/`<dd>` pair, so
 * it goes inside the page's own `<dl>`. Informational only: no colour, no comparison.
 */
export function ShareStat({ value, label = 'Your share', hint }: ShareStatProps) {
  return (
    <div>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-2xl font-semibold text-foreground">{value}</dd>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
