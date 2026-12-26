import * as React from 'react';
import { getCyberEco } from '@/lib/cybereco';
import { safeNext, withBase } from '@/lib/href';
import ErrorBoundary from './ErrorBoundary';

/**
 * `/auth/cybereco/` (ADR 0033): the CyberEco hub sends the person back here
 * with `?code&state`. The SDK checks the state, exchanges the code with PKCE
 * and verifies the ID token; then the person goes back to the page they came
 * from (`returnTo`, validated by `safeNext`). It never loads JustSplit's
 * Supabase client: that client would try to read the same `?code` as its own.
 */
export default function CyberEcoCallbackIsland() {
  return (
    <ErrorBoundary name="CyberEcoCallbackIsland">
      <Inner />
    </ErrorBoundary>
  );
}

function Inner() {
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    getCyberEco()
      .then((eco) => eco.auth.handleCallback())
      .then(({ returnTo }) => {
        if (!cancelled) window.location.replace(withBase(safeNext(returnTo)));
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, []);

  if (failed) {
    return (
      <div role="alert" className="flex flex-col gap-2">
        <p className="text-sm text-foreground">Your CyberEco account could not be connected.</p>
        <a className="text-sm underline" href={withBase('/profile/')}>
          Back to your profile
        </a>
      </div>
    );
  }
  return <p className="text-sm text-muted-foreground">Connecting your CyberEco account…</p>;
}
