import { SupabaseAuthAdapter, SupabaseProfileStore } from '@cyber-eco/supabase';
import type { AuthAdapter, ProfileStore, StorageAdapter } from '@cyber-eco/types';
import type { AuthProfile } from '@/schemas/profile';
import { supabase } from './client';
import { RelationalSupabaseAdapter } from './relational-adapter';
import { schemaMap } from './schema-map';
import { resolveDataBackend, resolveGroupsConsent, type DataBackend } from './hub/backend';
import { LazyHubAdapter } from './hub/lazy-hub-adapter';
import { CyberEcoAuthAdapter, LocalProfileStore } from './hub/cybereco-auth';

/**
 * The single place that constructs data-layer adapters (plan B2a, spec D1/D3).
 * Nothing outside `src/lib/data/` imports `@cyber-eco/supabase`
 * (enforced by `src/tests/data-boundary.test.ts`).
 *
 * Storage: the upstream `SupabaseStorageAdapter` is document mode only
 * (`public.documents`, owner-only RLS), which spec D1 forbids for shared
 * data. Until the hub publishes relational mode (plan H2) this exports the
 * contingency `RelationalSupabaseAdapter` (plan B5a), always constructed with
 * `{ schemaMap }` — never falling back to document mode; afterwards it
 * becomes `new SupabaseStorageAdapter(() => client, { schemaMap })`. The
 * boundary test fails if either adapter is ever constructed here without a
 * `schemaMap`.
 */
export const dataBackend: DataBackend = resolveDataBackend(
  import.meta.env.PUBLIC_JUSTSPLIT_BACKEND as string | undefined,
);

export const storageAdapter: StorageAdapter | null =
  dataBackend === 'hub'
    ? new LazyHubAdapter({
        client: async () => {
          const [{ getCyberEco }, { groups }] = await Promise.all([
            import('@/lib/cybereco'),
            import('@cyber-eco/sdk/groups'),
          ]);
          return groups(await getCyberEco());
        },
        selfId: () => authAdapter?.getCurrentUser()?.uid ?? null,
        // Null until the groups notice exists: creating a group then refuses (ADR 0034).
        consent: resolveGroupsConsent(
          import.meta.env.PUBLIC_CYBERECO_GROUPS_NOTICE_VERSION as string | undefined,
          import.meta.env.PUBLIC_CYBERECO_GROUPS_NOTICE_SHA256 as string | undefined,
        ),
      })
    : supabase
      ? new RelationalSupabaseAdapter(() => supabase!, { schemaMap })
      : null;

/**
 * Auth for `@cyber-eco/auth`'s `<AuthProvider>` (plan B4). On the hub backend it is CyberEco's (ADR 0034
 * §10): sign-in goes to the hub and the current user is the CyberEco account.
 */
export const authAdapter: AuthAdapter | null =
  dataBackend === 'hub'
    ? new CyberEcoAuthAdapter(async () => (await import('@/lib/cybereco')).getCyberEco())
    : supabase
      ? new SupabaseAuthAdapter(supabase)
      : null;

/**
 * Public profile rows (`public.profiles`, plan B2); never a source of
 * identity. Typed `AuthProfile` (not the wider `JustSplitProfile`) because
 * this is the exact instance handed to `<AuthProvider>`'s `config`
 * (`AuthConfig<AuthProfile>` — see `src/lib/auth-context.ts`); every row it
 * reads or writes went through `createJustSplitProfile`, which always stamps
 * a `name`.
 */
export const profileStore: ProfileStore<AuthProfile> | null =
  dataBackend === 'hub'
    ? new LocalProfileStore<AuthProfile>()
    : supabase
      ? new SupabaseProfileStore<AuthProfile>(supabase, 'profiles')
      : null;
