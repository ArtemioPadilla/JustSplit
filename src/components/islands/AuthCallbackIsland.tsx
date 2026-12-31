import * as React from 'react';
import { completeOAuthSignIn } from '@/stores/auth';
import { claimInviteAfterSignIn } from '@/lib/invite-claim';
import { withBase } from '@/lib/href';
import { Skeleton } from '@/components/ui/skeleton';
import ErrorBoundary from './ErrorBoundary';

/**
 * `/auth/callback.astro` (plan B4). When this mounts, supabase-js has started
 * the PKCE exchange (`detectSessionInUrl: true`, B2a), and
 * `AuthProvider`'s listener (wherever an `AuthIsland` is mounted next, e.g.
 * the header) will pick up the new session. This island waits for that
 * exchange to finish (`completeOAuthSignIn`), then hands off to `next`: the
 * value `signInWithGoogle` stashed in `sessionStorage` before the redirect
 * (never round-tripped through the OAuth provider), validated by `safeNext`.
 * A failed exchange goes back to the sign-in page.
 *
 * F10b (spec F10 §4.3): for someone who joined through an invitation, this is the first moment a confirmed
 * session exists, so the invitation is claimed here (the database creates the friendship with the inviter)
 * before leaving. The claim is bounded and silent: signing in never waits long for it, and the dashboard
 * claims again.
 */
/** What `completeOAuthSignIn` returns when the exchange failed: there is no session to claim with. */
const SIGN_IN_PATH = '/auth/signin/';

export default function AuthCallbackIsland() {
  return (
    <ErrorBoundary name="AuthCallbackIsland">
      <AuthCallbackInner />
    </ErrorBoundary>
  );
}

function AuthCallbackInner() {
  React.useEffect(() => {
    let cancelled = false;
    // Navigate only once supabase-js has finished the PKCE exchange; leaving
    // earlier aborts the token request and the sign-in is lost.
    void completeOAuthSignIn().then(async (target) => {
      if (target !== SIGN_IN_PATH) await claimInviteAfterSignIn().catch(() => {});
      if (!cancelled) location.replace(withBase(target));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return <Skeleton className="h-24 w-full" aria-label="Signing you in…" />;
}
