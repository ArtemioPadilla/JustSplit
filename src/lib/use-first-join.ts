import * as React from 'react';
import { claimInviteOnce, dismissFirstJoin, readFirstJoin, type FirstJoin } from './invite-claim';

/**
 * The dashboard's one-time "You're connected with <inviter>" card (F10b, spec F10 §3.4). Claims the
 * invitation once per user (a no-op after the first answer), then reads who invited them from this device.
 * The first render says "nothing" on server and client alike (hydration-safe); the card appears after the
 * effect. A user who did not join through an invitation never sees it.
 */
export function useFirstJoin(uid: string | undefined): {
  firstJoin: FirstJoin | null;
  dismiss: () => void;
} {
  const [firstJoin, setFirstJoin] = React.useState<FirstJoin | null>(null);

  React.useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    void claimInviteOnce(uid).then((result) => {
      if (!cancelled) setFirstJoin(result);
    });
    return () => {
      cancelled = true;
    };
  }, [uid]);

  const dismiss = React.useCallback(() => {
    if (uid) dismissFirstJoin(uid);
    setFirstJoin(uid ? readFirstJoin(uid) : null);
  }, [uid]);

  return { firstJoin, dismiss };
}
