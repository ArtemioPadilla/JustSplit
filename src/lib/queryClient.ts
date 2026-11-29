import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';
import {
  persistQueryClient,
  type Persister,
} from '@tanstack/query-persist-client-core';
import { get, set, del } from 'idb-keyval';
import { reportIfSessionExpired } from './session-expiry';

const IDB_PERSIST_KEY = 'tanstack-query-cache';

// The shared persister key and the sign-out wipe live in a tiny module so
// signOut() never needs this chunk (plan B19); re-exported for existing callers.
export { JUSTSPLIT_QUERY_IDB_KEY, clearPersistedQueryCache } from './query-cache-key';

/**
 * idb-keyval-backed Persister. Stores the whole TanStack Query cache as one
 * JSON-serializable object under a single key in IndexedDB.
 */
export function createIdbPersister(idbKey: string = IDB_PERSIST_KEY): Persister {
  return {
    persistClient: async (client) => {
      await set(idbKey, client);
    },
    restoreClient: async () => {
      return (await get(idbKey)) ?? undefined;
    },
    removeClient: async () => {
      await del(idbKey);
    },
  };
}

/**
 * Creates a QueryClient + (optionally) wires it up to persistence.
 *
 * Persistence is OPT-IN at the query level: a query opts in by setting
 *   useQuery({ queryKey, queryFn, meta: { persist: true } })
 * The dehydrate filter below excludes queries without that meta flag, so
 * the persister never touches transient queries (avatars, search-as-you-type,
 * one-off pings) that would just bloat the cache.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    // An expired or revoked session fails every request alike; one central handler (plan B21b)
    // signs the device out and sends the person to sign in instead of each screen showing a
    // generic error with a Retry that cannot work.
    queryCache: new QueryCache({ onError: (error) => reportIfSessionExpired(error) }),
    mutationCache: new MutationCache({ onError: (error) => reportIfSessionExpired(error) }),
    defaultOptions: {
      queries: {
        // Sensible offline-first defaults — long staleTime so cached data is
        // shown immediately on revisit; tweak per query if needed.
        staleTime: 5 * 60 * 1000,
        gcTime: 24 * 60 * 60 * 1000,
        refetchOnWindowFocus: false,
        retry: 1,
      },
      mutations: {
        // Plan B19c (ADR 0015): never queue a write silently. The default 'online' mode PAUSES a
        // mutation started while offline (mutationFn is never called, so the data layer's
        // OfflineWriteError guard never runs) and RESUMES it on reconnect. 'always' runs it, the
        // guard refuses it, and the caller's error path says so. Queries keep the default, so reads
        // pause offline and are served from the cache.
        networkMode: 'always',
      },
    },
  });
}

/**
 * Predicate for which queries get written to IndexedDB.
 *
 * Two conditions, both required:
 *  - the query opted in via `meta.persist === true`
 *  - the query has settled successfully — TanStack v5's `dehydrate()`
 *    includes *pending* queries by default, and a dehydrated pending query
 *    carries its in-flight `promise`, which IndexedDB's structured clone
 *    rejects (`DataCloneError: #<Promise> could not be cloned`).
 */
export function shouldPersistQuery(query: {
  state: { status: string };
  meta?: Record<string, unknown> | null;
}): boolean {
  return (
    query.state.status === 'success' &&
    Boolean(query.meta && (query.meta as { persist?: boolean }).persist)
  );
}

/**
 * Thrown when the idb-keyval persister fails to restore the cached Query
 * client (plan B17b, ADR 0008) — e.g. IndexedDB is blocked, over quota, or
 * the stored payload is corrupt. `@tanstack/query-persist-client-core`'s
 * `persistQueryClientRestore` already calls `persister.removeClient()` on
 * this path before re-throwing (persist.js), so the stale/corrupt entry is
 * gone by the time this fires — a subsequent normal network fetch is
 * unaffected either way (`useLiveQuery`'s FETCH-THEN-LISTEN subscription
 * never depended on the persister having succeeded).
 */
export class QueryCacheRestoreError extends Error {
  constructor(cause: unknown) {
    super('Failed to restore the persisted query cache.');
    this.name = 'QueryCacheRestoreError';
    this.cause = cause;
  }
}

/**
 * Attach the idb-keyval persister to a QueryClient. Returns a cleanup function
 * that detaches and removes the persisted cache.
 *
 * Only successfully-settled queries with `meta.persist === true` are written
 * to disk (see `shouldPersistQuery`).
 */
export function attachPersister(
  client: QueryClient,
  options?: {
    idbKey?: string;
    /** Test-only injection point — production callers always get the real idb-keyval persister. */
    persister?: Persister;
    /** Called once if `persister.restoreClient()` rejects (plan B17b: QueryProvider surfaces this as its recovery-action fallback). */
    onRestoreError?: (error: QueryCacheRestoreError) => void;
  },
): () => void {
  const persister = options?.persister ?? createIdbPersister(options?.idbKey);
  const [unsubscribe, restored] = persistQueryClient({
    queryClient: client,
    persister,
    maxAge: 24 * 60 * 60 * 1000, // 24h
    dehydrateOptions: {
      shouldDehydrateQuery: shouldPersistQuery,
    },
  });
  // `restored` rejects when persistQueryClientRestore's own restore step
  // throws (persist.js re-throws after removeClient()) — without this
  // `.catch`, that would be an unhandled promise rejection AND silently
  // invisible to the caller. Restore succeeding is the common case and
  // needs no handling here: hydrate() already ran inside persistQueryClient.
  restored.catch((cause: unknown) => {
    options?.onRestoreError?.(new QueryCacheRestoreError(cause));
  });
  return unsubscribe;
}
