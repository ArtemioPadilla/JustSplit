import * as React from 'react';
import { createDisposer } from '@/lib/disposer';
import { Button } from '@/components/ui/button';

/** How long a skeleton may stand alone before we admit it is slow. */
const SLOW_AFTER_MS = 8000;

/**
 * Rendered next to a loading skeleton (B21e). After a few seconds it says so
 * plainly and offers Retry (a reload re-runs sign-in and every request), so a
 * stalled connection never looks like an app that is still working.
 */
export default function SlowLoadHint() {
  const [slow, setSlow] = React.useState(false);

  React.useEffect(() => {
    const d = createDisposer();
    d.timeout(SLOW_AFTER_MS, () => setSlow(true));
    return d.dispose;
  }, []);

  if (!slow) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
      <span>This is taking longer than usual. Check your connection.</span>
      <Button type="button" variant="outline" size="sm" onClick={() => window.location.reload()}>
        Retry
      </Button>
    </div>
  );
}
