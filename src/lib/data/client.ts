import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { resolveSupabaseEnv } from './env';
import { createTimeoutFetch } from './fetch-timeout';

/**
 * The ONLY module that creates a Supabase client (plan B2a; CLAUDE.md rule 7).
 * Islands and stores never import `@supabase/supabase-js`: data goes through
 * `src/lib/data/repos/*` over the StorageAdapter built in `./adapter.ts`.
 *
 * Guarded (Inceptor `docs/recipes/auth-supabase.md` §2): a build without the
 * public config — `ci.yml` on purpose — yields `supabase === null` and
 * `supabaseEnabled === false`; islands then render an `Alert` instead of
 * crashing.
 */
const env = resolveSupabaseEnv({
  PUBLIC_SUPABASE_URL: import.meta.env.PUBLIC_SUPABASE_URL as string | undefined,
  PUBLIC_SUPABASE_KEY: import.meta.env.PUBLIC_SUPABASE_KEY as string | undefined,
  PUBLIC_SUPABASE_LOCAL: import.meta.env.PUBLIC_SUPABASE_LOCAL as string | undefined,
  PROD: import.meta.env.PROD,
});

export const supabaseEnabled = env.enabled;

export const supabase: SupabaseClient | null = env.enabled
  ? createClient(env.url, env.key, {
      // A hung request becomes an error (and the screen's Retry) instead of a skeleton forever (B21e).
      global: { fetch: createTimeoutFetch() },
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: 'pkce',
      },
    })
  : null;

/** Thrown when data access is attempted in a build without Supabase config. */
export class SupabaseDisabledError extends Error {
  constructor() {
    super('Supabase is not configured for this build (PUBLIC_SUPABASE_URL / PUBLIC_SUPABASE_KEY).');
    this.name = 'SupabaseDisabledError';
  }
}

/** Returns the client or throws; for code paths that already checked `supabaseEnabled`. */
export function requireSupabase(): SupabaseClient {
  if (!supabase) throw new SupabaseDisabledError();
  return supabase;
}

/**
 * Postgres functions the app may call (defined in plan B2, `SECURITY DEFINER`
 * with a narrow return shape). Keeping the allowlist here keeps every `rpc`
 * call inside this file's import boundary (B5a `repos.profiles`).
 */
export interface PublicProfileRow {
  id: string;
  name: string | null;
  avatarUrl: string | null;
}

export interface RpcFunctions {
  /** Exact, confirmed-email lookup on `auth.users` (plan B2 fn 9); authenticated only. */
  find_profile_by_email: { args: { p_email: string }; returns: PublicProfileRow[] };
  /** Names/avatars of users who share a row with the caller (plan B2 fn 10); max 200 ids. */
  find_profiles_by_ids: { args: { ids: string[] }; returns: PublicProfileRow[] };
}

export type RpcName = keyof RpcFunctions;

/**
 * `find_profile_by_email` raises SQLSTATE `P0429` / `rate_limited` past its
 * per-caller hourly limit (plan B2d, ADR 0013). `rpc()` maps it to this typed
 * error so callers can show their own sentence: the raw database text and code
 * never reach the UI, and the limit itself is deliberately not part of the
 * message.
 */
export class LookupRateLimitedError extends Error {
  constructor() {
    super('Too many email lookups in a short time.');
    this.name = 'LookupRateLimitedError';
  }
}

function isLookupRateLimited(error: { code?: string; message?: string }): boolean {
  return error.code === 'P0429' || error.message === 'rate_limited';
}

/**
 * Typed wrapper over `supabase.rpc`; throws the PostgREST error instead of
 * returning it, except the lookup rate limit, which becomes a
 * `LookupRateLimitedError`.
 */
export async function rpc<N extends RpcName>(
  name: N,
  args: RpcFunctions[N]['args'],
  client: SupabaseClient | null = supabase,
): Promise<RpcFunctions[N]['returns']> {
  if (!client) throw new SupabaseDisabledError();
  const { data, error } = await client.rpc(name, args);
  if (error) throw isLookupRateLimited(error) ? new LookupRateLimitedError() : error;
  return (data ?? []) as RpcFunctions[N]['returns'];
}

export interface OAuthRedirectResult {
  error: Error | null;
}

/**
 * The one raw-SDK call `src/stores/auth.ts`'s `signInWithGoogle` needs (plan
 * B4). `AuthAdapter.signInWithProvider` cannot express a per-call
 * `redirectTo`, so Google sign-in bypasses it and calls
 * `client.auth.signInWithOAuth` directly — kept here, not in the store, so
 * `@supabase/supabase-js` is never imported outside `src/lib/data/`
 * (CLAUDE.md rule 7, `src/tests/data-boundary.test.ts`). Never throws: the
 * SDK error is returned, not raised, matching `AuthAdapter`'s own methods.
 */
export async function signInWithOAuthRedirect(
  provider: 'google',
  redirectTo: string,
  client: SupabaseClient | null = supabase,
): Promise<OAuthRedirectResult> {
  if (!client) return { error: new SupabaseDisabledError() };
  const { error } = await client.auth.signInWithOAuth({ provider, options: { redirectTo } });
  return { error };
}

export interface SignUpResult {
  /** True when Supabase created the account but returned no session: email confirmation is on. */
  needsConfirmation: boolean;
  error: Error | null;
}

/**
 * Email/password sign-up with the confirmation link sent to `emailRedirectTo`
 * (plan B21q, runbook L0). `AuthAdapter.signUp` cannot pass `emailRedirectTo`,
 * so without this the link would land on the project's Site URL instead of
 * `/auth/callback/`, where the PKCE exchange runs. Same metadata as the adapter
 * (`display_name`), same `@supabase/supabase-js` boundary as
 * `signInWithOAuthRedirect` above. The adapter's own `onAuthStateChange`
 * listener still sees the new session when one is returned (confirmation off),
 * so `AuthProvider` creates the profile exactly as before. With confirmation on
 * there is no session (also for an address that is already registered: Supabase
 * answers the same way, so nothing is enumerated). Never throws.
 */
export async function signUpWithEmailRedirect(
  email: string,
  password: string,
  displayName: string,
  emailRedirectTo: string,
  client: SupabaseClient | null = supabase,
  inviteCode?: string,
): Promise<SignUpResult> {
  if (!client) return { needsConfirmation: false, error: new SupabaseDisabledError() };
  const { data, error } = await client.auth.signUp({
    email,
    password,
    options: {
      // `invite_code` lands in `user_metadata.invite_code`, where the Before User Created hook reads it
      // (F10a, ADR 0032). Without an invitation the key is absent, not empty.
      data: inviteCode
        ? { display_name: displayName, invite_code: inviteCode }
        : { display_name: displayName },
      emailRedirectTo,
    },
  });
  if (error) return { needsConfirmation: false, error };
  return { needsConfirmation: !data.session, error: null };
}

/**
 * Sends the sign-up confirmation email again (plan B21q), to the same
 * `emailRedirectTo` as the first one. For someone whose email did not arrive;
 * Supabase rate-limits it (`over_email_send_rate_limit`) and answers the same
 * for an unknown address, so nothing is enumerated. Never throws.
 */
export async function resendSignupEmail(
  email: string,
  emailRedirectTo: string,
  client: SupabaseClient | null = supabase,
): Promise<{ error: Error | null }> {
  if (!client) return { error: new SupabaseDisabledError() };
  const { error } = await client.auth.resend({
    type: 'signup',
    email,
    options: { emailRedirectTo },
  });
  return { error };
}

/**
 * `/auth/reset-password.astro` needs to tell apart "the visitor just landed
 * from the recovery email link" from an ordinary sign-in, to switch from the
 * request form to the update-password form. `AuthAdapter.onAuthStateChanged`
 * (`SupabaseAuthAdapter`) discards the Supabase event type and forwards only
 * the mapped user, so it cannot make that distinction — this calls
 * `client.auth.onAuthStateChange` directly, filtered to `PASSWORD_RECOVERY`,
 * kept here for the same `@supabase/supabase-js`-boundary reason as
 * `signInWithOAuthRedirect` above. A no-op (returns a callable unsubscribe)
 * without a client.
 */
export function onPasswordRecovery(
  callback: () => void,
  client: SupabaseClient | null = supabase,
): () => void {
  if (!client) return () => {};
  const { data } = client.auth.onAuthStateChange((event) => {
    if (event === 'PASSWORD_RECOVERY') callback();
  });
  return () => data.subscription.unsubscribe();
}

export interface SessionWaitResult {
  signedIn: boolean;
  /** The signed-in user's id (from the session, never from a prop or the URL); null when signed out. */
  userId: string | null;
  error: Error | null;
}

/**
 * Resolves once supabase-js has finished initializing, including the PKCE
 * code exchange it starts from the URL on `/auth/callback/`
 * (`detectSessionInUrl: true`): `getSession()` awaits that initialization.
 * The callback page must not navigate before this resolves, or the exchange
 * request is aborted and the sign-in is lost (plan B4).
 */
export async function waitForSession(
  client: SupabaseClient | null = supabase,
): Promise<SessionWaitResult> {
  if (!client) return { signedIn: false, userId: null, error: new SupabaseDisabledError() };
  const { data, error } = await client.auth.getSession();
  return {
    signedIn: Boolean(data.session),
    userId: data.session?.user.id ?? null,
    error: error ?? null,
  };
}
