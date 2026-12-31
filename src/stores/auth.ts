import type { AuthUser } from '@cyber-eco/types';
import { markSignedOut } from '@/lib/cybereco-auto-signin';
import type { AuthProfile, JustSplitProfile } from '@/schemas/profile';
import type { GuardUser } from '@/lib/route-guard';
import { authAdapter, profileStore } from '@/lib/data/adapter';
import { CyberEcoAuthAdapter } from '@/lib/data/hub/cybereco-auth';
import {
  SupabaseDisabledError,
  signInWithOAuthRedirect,
  resendSignupEmail,
  signUpWithEmailRedirect,
  waitForSession,
} from '@/lib/data/client';
import { safeNext, withBase } from '@/lib/href';
import { assertOnline } from '@/lib/offline-write';
import {
  clearAuthLogTraces,
  clearPersistedQueryCache,
  clearSupabaseSessionTokens,
} from '@/lib/query-cache-key';

/**
 * Cross-island session state (plan B4, spec D3: Nano Stores, never React
 * Context, for state shared between islands). `AuthBridge` is the only
 * writer of these three; every other island reads them with
 * `useStore(...)` from `@nanostores/react`.
 */

import { $authReady, $profile, $user } from './session';

// Re-exported so existing importers keep working; the atoms themselves live in
// ./session.ts, which has no data-layer dependency (public pages read them).
export { $authReady, $profile, $user };

/**
 * Actions below call `authAdapter`/`profileStore` (from `src/lib/data/adapter.ts`)
 * directly rather than `useAuth()` — they must work from any island,
 * including the `/auth/*` form islands, which are NOT mounted inside an
 * `AuthIsland`/`<AuthProvider>` tree (that tree exists to mirror an
 * ALREADY-signed-in session into these stores; signing in for the first time
 * needs no session to mirror yet). Session changes still reach `$user`/
 * `$profile` the normal way: `AuthProvider`'s own `onAuthStateChanged`
 * listener (wherever an `AuthIsland` is mounted, e.g. the header) fires and
 * `AuthBridge` mirrors it.
 */
function requireAuthAdapter() {
  if (!authAdapter) throw new SupabaseDisabledError();
  return authAdapter;
}

function requireProfileStore() {
  if (!profileStore) throw new SupabaseDisabledError();
  return profileStore;
}

export async function signIn(email: string, password: string): Promise<void> {
  await requireAuthAdapter().signIn(email, password);
}

/**
 * Creates the account (plan B4) and says whether the person must confirm their
 * email before they can sign in (plan B21q): production Supabase requires it
 * (ADR 0009 decision 7), the local stack does too. The confirmation link lands
 * on `/auth/callback/` on the current origin, like Google sign-in, so the PKCE
 * exchange runs where the code verifier was stored.
 */
export async function signUp(
  email: string,
  password: string,
  displayName: string,
  inviteCode?: string,
): Promise<{ needsConfirmation: boolean }> {
  const redirect = confirmationRedirect();
  // The invitation code rides along as `options.data.invite_code`; the database's Before User Created hook
  // is what enforces it (F10a, ADR 0032). The client never decides who may join.
  const { needsConfirmation, error } = inviteCode
    ? await signUpWithEmailRedirect(email, password, displayName, redirect, undefined, inviteCode)
    : await signUpWithEmailRedirect(email, password, displayName, redirect);
  if (error) throw error;
  return { needsConfirmation };
}

function confirmationRedirect(): string {
  return new URL(withBase('/auth/callback/'), location.origin).href;
}

/**
 * Sends the sign-up confirmation email again (plan B21q), for a person whose
 * first one did not arrive. Like `signUp` it is auth plumbing, not a write to
 * the person's data, so it is not offline-blocked; offline it fails with the
 * "You're offline" sentence from `auth-errors`.
 */
export async function resendConfirmation(email: string): Promise<void> {
  const { error } = await resendSignupEmail(email, confirmationRedirect());
  if (error) throw error;
}

/**
 * Signs out and clears this device's copy of the user's data (ADR 0004: the
 * idb-stored cache is a copy of their groups/expenses/settlements — it must
 * not linger for the next person to use this device). The wipe runs whether or
 * not the network sign-out succeeds (plan B21b): offline, the server call
 * throws, and without this the previous user's cache would stay on the device.
 * When it fails, the local tokens are removed instead, so this browser is
 * signed out either way; the server-side session simply expires on its own.
 */
export async function signOut(): Promise<void> {
  try {
    await requireAuthAdapter().signOut();
  } catch (error) {
    if (error instanceof SupabaseDisabledError) throw error;
    clearSupabaseSessionTokens();
  } finally {
    // An open cybere.co session must not sign the person straight back in (hub backend).
    markSignedOut();
    clearAuthLogTraces();
    // The wipe comes from the tiny key module (idb-keyval only), never the Query
    // client chunk: that chunk is lazy on /auth/* and could fail to load AFTER the
    // session is gone, leaving the signed-out user's cache on the device (plan B19).
    await clearPersistedQueryCache();
  }
}

export async function resetPassword(email: string): Promise<void> {
  const redirectTo = new URL(withBase('/auth/reset-password/'), location.origin).href;
  await requireAuthAdapter().resetPassword(email, { redirectTo });
}

export async function updatePassword(newPassword: string): Promise<void> {
  assertOnline(); // plan B19c: profile and credential writes need a connection (ADR 0015)
  await requireAuthAdapter().updatePassword(newPassword);
}

export async function updateDisplayProfile(update: {
  displayName?: string;
  photoURL?: string;
}): Promise<void> {
  assertOnline(); // plan B19c: profile and credential writes need a connection (ADR 0015)
  await requireAuthAdapter().updateDisplayProfile(update);
}

/**
 * Full-profile update: writes the `profiles` row, mirrors `name`/`avatarUrl`
 * into the auth identity (so `currentUser.displayName`/`photoURL` — and
 * hence a freshly-created profile elsewhere — stay in sync), then refreshes
 * `$profile` from the store (plan B4).
 */
export async function updateProfile(partial: Partial<AuthProfile>): Promise<void> {
  assertOnline(); // plan B19c: profile and credential writes need a connection (ADR 0015)
  const uid = $user.get()?.uid;
  if (!uid) throw new Error('updateProfile: no signed-in user');
  const store = requireProfileStore();
  await store.update(uid, partial);

  const displayUpdate: { displayName?: string; photoURL?: string } = {};
  if (partial.name) displayUpdate.displayName = partial.name;
  if (partial.avatarUrl) displayUpdate.photoURL = partial.avatarUrl;
  if (Object.keys(displayUpdate).length > 0) {
    await requireAuthAdapter().updateDisplayProfile(displayUpdate);
  }

  const refreshed = await store.get(uid);
  if (refreshed) $profile.set(refreshed);
}

const GOOGLE_NEXT_KEY = 'justsplit:auth:next';

/**
 * Google sign-in bypasses `AuthAdapter.signInWithProvider` on purpose (plan
 * B4): it calls `signInWithOAuth({provider:'google'})` with no
 * `options.redirectTo`, which would land the return on the Supabase
 * project's single Site URL — the wrong origin for staging vs production (one
 * shared project) and unusable there anyway, since the PKCE verifier lives in
 * the originating origin's localStorage. `signInWithOAuthRedirect` (in
 * `src/lib/data/client.ts`) calls the client directly with an explicit
 * `redirectTo` on the CURRENT origin instead.
 *
 * `next` is stashed in `sessionStorage` — never passed through the OAuth
 * round-trip — and read back (through `safeNext`) by `/auth/callback.astro`
 * after the redirect. The page unloads on a real redirect, so this promise
 * only ever resolves (or rejects) when Supabase reports an error before
 * navigating away.
 */
export async function signInWithGoogle(next?: string): Promise<void> {
  if (next) {
    try {
      sessionStorage.setItem(GOOGLE_NEXT_KEY, next);
    } catch {
      // Safari private mode / storage disabled — Google sign-in still works,
      // the post-login redirect just falls back to '/'.
    }
  }
  const redirectTo = new URL(withBase('/auth/callback/'), location.origin).href;
  const { error } = await signInWithOAuthRedirect('google', redirectTo);
  if (error) throw error;
}

/**
 * Sign-in with CyberEco (ADR 0034 §10), on the hub backend: goes to the hub and comes back through
 * `/auth/cybereco/` to `next` (validated through `safeNext`). The page unloads on a real redirect.
 */
export async function signInWithCyberEco(next?: string): Promise<void> {
  const adapter = requireAuthAdapter();
  if (!(adapter instanceof CyberEcoAuthAdapter))
    throw new Error('This build signs in with JustSplit, not CyberEco.');
  await adapter.signInWithCyberEco(safeNext(next ?? '/'));
}

/** Reads and clears the stashed `next` target, validated through `safeNext`. */
export function consumeGoogleNext(): string {
  let next: string | null = null;
  try {
    next = sessionStorage.getItem(GOOGLE_NEXT_KEY);
    sessionStorage.removeItem(GOOGLE_NEXT_KEY);
  } catch {
    // Storage unavailable — fall through to the safe default.
  }
  return safeNext(next);
}

/**
 * Adapts the session to the ONE gating module's `GuardUser` (CLAUDE.md
 * "Auth gating rules"; `src/lib/route-guard.tsx`). Roles are granted from
 * the session alone — `'user'` for anyone signed in, nothing more — never
 * from the user-writable `profiles` row: `isAdmin`/`permissions` there grant
 * nothing in JustSplit. `profile` is accepted only so callers can pass it
 * through for display data (name, avatar) alongside the guard check; it is
 * not read here.
 */
export function toGuardUser(
  user: AuthUser | null,
  _profile: JustSplitProfile | null,
): GuardUser | null {
  if (!user) return null;
  return { id: user.uid, roles: ['user'], flags: {} };
}

/**
 * `/auth/callback/` (plan B4): waits for supabase-js to finish the PKCE
 * exchange, then returns where to go. On success that is the stashed `next`
 * (through `safeNext`); when the exchange failed it is the sign-in page, so
 * the visitor can try again instead of landing signed-out on a guarded page.
 * The stash is consumed either way.
 */
export async function completeOAuthSignIn(): Promise<string> {
  const { signedIn } = await waitForSession();
  const next = consumeGoogleNext();
  return signedIn ? next : '/auth/signin/';
}
