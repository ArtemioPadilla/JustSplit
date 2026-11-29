import * as React from 'react';
import { clearPersistedQueryCache, purgeOtherUsersQueryCache } from '@/lib/query-cache-key';
import { useAuth } from '@/lib/auth-context';
import { $authReady, $profile, $user } from '@/stores/auth';

/**
 * Mirrors `useAuth()` into the cross-island Nano Stores (plan B4). Renders
 * nothing; mounted as a child of `<AuthProvider>` inside `AuthIsland`.
 *
 * Never subscribes to `adapter.onAuthStateChanged` itself — the provider
 * already owns that listener and the `profileStore.get → set` bootstrap. A
 * second listener here would double the `INITIAL_SESSION` callbacks and race
 * the profile creation (plan B4).
 */
export default function AuthBridge(): null {
  const { currentUser, userProfile, isLoading } = useAuth();

  const hadUser = React.useRef(false);

  React.useEffect(() => {
    $user.set(currentUser);
  }, [currentUser]);

  // Session hygiene (plan B21b): the persisted cache is a copy of one user's data. When a user
  // signs in, drop every other user's copy; when a session that existed ends, whatever the cause
  // (sign-out, expired or revoked token), drop them all. Failures are ignored: the wipe is
  // best-effort here and signOut() / Reset local data report their own.
  const uid = currentUser?.uid ?? null;
  React.useEffect(() => {
    if (uid) {
      hadUser.current = true;
      void purgeOtherUsersQueryCache(uid).catch(() => {});
    } else if (hadUser.current) {
      hadUser.current = false;
      void clearPersistedQueryCache().catch(() => {});
    }
  }, [uid]);

  React.useEffect(() => {
    $profile.set(userProfile);
  }, [userProfile]);

  React.useEffect(() => {
    // The session is known from local storage before the provider finishes its profile read
    // (it clears isLoading only after that read). Gating needs the session alone (toGuardUser),
    // so waiting for the profile would put one extra round trip before every data request
    // (plan B21b). A signed-out visitor still waits for isLoading: no user yet is not "no session".
    $authReady.set(!isLoading || currentUser !== null);
  }, [isLoading, currentUser]);

  return null;
}
