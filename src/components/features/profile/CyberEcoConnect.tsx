import * as React from 'react';
import type { CyberEco, User } from '@cyber-eco/sdk';

import { Button } from '@/components/ui/button';
import { getCyberEco } from '@/lib/cybereco';
import { refuseIfOffline } from '@/lib/offline-write';
import { useCanWrite } from '@/lib/use-can-write';
import { notifyError } from '@/stores/notifications';

/** Where the hub sends the person back after connecting (validated by `safeNext` on return). */
const RETURN_TO = '/profile/';

type State =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'ready'; eco: CyberEco; user: User | null };

/**
 * `/profile`'s "CyberEco account" section (ADR 0033): connect the CyberEco
 * account this person will use once their groups move to the hub. It never
 * touches JustSplit's own session or data. Mounted only when the build turns
 * the feature on (`AccountSettings` loads it lazily).
 */
export function CyberEcoConnect() {
  const [state, setState] = React.useState<State>({ kind: 'loading' });
  const [busy, setBusy] = React.useState(false);
  const { canWrite } = useCanWrite();

  React.useEffect(() => {
    let off: (() => void) | undefined;
    let cancelled = false;
    getCyberEco()
      .then((eco) => {
        if (cancelled) return;
        off = eco.auth.subscribe((user) => setState({ kind: 'ready', eco, user }));
      })
      .catch(() => !cancelled && setState({ kind: 'unavailable' }));
    return () => {
      cancelled = true;
      off?.();
    };
  }, []);

  async function connect(eco: CyberEco) {
    if (refuseIfOffline()) return;
    setBusy(true);
    try {
      await eco.auth.signIn({ returnTo: RETURN_TO }); // navigates to the hub
    } catch {
      setBusy(false);
      notifyError('Could not reach CyberEco. Try again in a moment.');
    }
  }

  async function disconnect(eco: CyberEco) {
    setBusy(true);
    try {
      await eco.auth.signOut();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-2" aria-labelledby="cybereco-connect-heading">
      <h3 id="cybereco-connect-heading" className="text-sm font-medium text-foreground">
        CyberEco account
      </h3>
      <p className="text-sm text-muted-foreground">
        Your groups will move to your CyberEco account later. Until then, everything stays in
        JustSplit and nothing is shared.
      </p>
      {state.kind === 'loading' && <p className="text-sm text-muted-foreground">Checking…</p>}
      {state.kind === 'unavailable' && (
        <p className="text-sm text-muted-foreground">CyberEco is not reachable right now.</p>
      )}
      {state.kind === 'ready' && state.user && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-foreground">
            Connected as{' '}
            <span className="font-medium">
              {state.user.email ?? state.user.name ?? 'your account'}
            </span>
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void disconnect(state.eco)}
          >
            Disconnect on this device
          </Button>
        </div>
      )}
      {state.kind === 'ready' && !state.user && (
        <Button
          type="button"
          className="self-start"
          disabled={busy || !canWrite}
          onClick={() => void connect(state.eco)}
        >
          Connect CyberEco account
        </Button>
      )}
    </section>
  );
}
