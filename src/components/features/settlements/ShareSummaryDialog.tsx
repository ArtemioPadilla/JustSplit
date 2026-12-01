import * as React from 'react';
import { buttonVariants } from '@/components/ui/button';
import { LazyDialog } from '@/components/ui/lazy-dialog';
import { cn } from '@/lib/utils';
import type { ShareSummaryDialogProps } from './ShareSummaryDialogImpl';

export type { ShareSummaryDialogProps };

// The dialog (Base UI dialog stack, the share/copy logic, the print view) loads on first use
// (plan B19b): the page shows a plain button until it is hovered, focused, touched or clicked.
// Sharing a summary is a READ of what the page already shows, so unlike the write dialogs this
// stand-in is never `aria-disabled` offline (spec §5). `src/tests/lazy-boundaries.test.ts` pins
// that this file never imports the dialog stack statically.
const load = () => import('./ShareSummaryDialogImpl');
const ShareSummaryDialogImpl = React.lazy(() =>
  load().then((m) => ({ default: m.ShareSummaryDialogImpl })),
);

/**
 * "Share summary" / "Remind <name>" / "Share what I owe" (F1b, spec 2026-11-29): a light shell
 * over `ShareSummaryDialogImpl`, which keeps the whole Dialog composition in one component
 * (CLAUDE.md compound-component rule). The stand-in carries the same accessible name, which
 * says who and how much ("Remind Beto about 112.50 EUR").
 */
export function ShareSummaryDialog(props: ShareSummaryDialogProps) {
  return (
    <LazyDialog
      impl={ShareSummaryDialogImpl}
      load={load}
      implProps={props}
      triggerProps={{
        'aria-label': props.triggerAriaLabel,
        className: cn(
          buttonVariants({ variant: props.triggerVariant ?? 'outline', size: props.triggerSize }),
        ),
      }}
    >
      {props.triggerLabel}
    </LazyDialog>
  );
}
