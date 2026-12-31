import * as React from 'react';
import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import type { QueryFilter } from '@cyber-eco/types';
import { reportIfSessionExpired } from '@/lib/session-expiry';
import { createDisposer } from '@/lib/disposer';
import type { LiveQueryCallback } from '../relational-adapter';
import { requireStorageAdapter } from '../require-adapter';

export interface UseLiveQueryOptions {
  /** Skips the subscription entirely (no signed-in user yet, etc). Default `true`. */
  enabled?: boolean;
  /** Opts the key into the idb persister (plan B5a: `meta: { persist: true }`, `shouldPersistQuery`). */
  persist?: boolean;
}

export type UseLiveQueryResult<T> = Omit<
  ReturnType<typeof useQuery<T[]>>,
  'isError' | 'isStale' | 'error' | 'refetch'
> & {
  /**
   * True when the adapter's subscription reported a failure AND there is
   * nothing to show (coordinator review, plan B8b). With cached rows (the
   * persisted cache, or an earlier emission) a failure is `isStale` instead:
   * ADR 0015 says reads keep working from the cache offline, so an offline
   * reload must render the cached rows, never an error screen (B21e).
   */
  isError: boolean;
  /** True when a refresh failed but cached `data` is still available: render it plus a notice. */
  isStale: boolean;
  /** The forwarded failure, or `null`. Never shown to the user verbatim — callers show a generic message. */
  error: Error | null;
  /** Clears the error and forces a full teardown + re-subscribe (the underlying `useQuery`'s own `refetch` is a no-op here — see below). */
  refetch: () => void;
  /**
   * True from a `refetch()` call until the re-opened subscription's next
   * emission (success or error) — orchestrator review, plan B8b: a caller
   * (e.g. `DashboardIsland`'s Retry button) can disable itself for exactly
   * that window. `refetch()` itself is ALSO bounded independently of any
   * caller checking this flag: a call while `isRetrying` is already true is
   * a no-op, so two rapid calls (e.g. a fast double-click before React
   * re-renders the disabled button) never stack a second re-subscribe.
   */
  isRetrying: boolean;
};

/**
 * The single network source for a "live" collection query (plan B5a, spec
 * D3). Subscribes `adapter.subscribeToQuery` inside a `useEffect` through
 * `createDisposer` (Inceptor island-lifecycle discipline); every emission is
 * written straight into the Query cache via `queryClient.setQueryData`. The
 * paired `useQuery` runs with `enabled: false` — `subscribeToQuery`'s
 * FETCH-THEN-LISTEN first emission IS the initial fetch, so its own
 * `queryFn` must never run (`queryFn` here is a safety fallback that reads
 * whatever is already cached and never actually gets invoked, since
 * `enabled: false` means TanStack Query never calls it).
 *
 * Because that `queryFn` never runs, the underlying `useQuery`'s own
 * `isError`/`error`/`refetch` are permanently inert — `refetch()` on it
 * would just re-resolve the cache, not retry anything. This hook overrides
 * all three: `isError`/`error` track the adapter's forwarded subscription
 * failure (coordinator review, plan B8b — a failed query used to be
 * silently indistinguishable from a genuinely empty result), and `refetch()`
 * bumps an internal generation counter that tears down and re-opens the
 * subscription from scratch.
 *
 * Non-live keys (detail pages) use `repos.*` through a normal `useQuery`
 * instead of this hook.
 */
export function useLiveQuery<T>(
  queryKey: QueryKey,
  collection: string,
  filters: QueryFilter[],
  options: UseLiveQueryOptions = {},
): UseLiveQueryResult<T> {
  const { enabled = true, persist = false } = options;
  const queryClient = useQueryClient();
  const queryKeyJson = JSON.stringify(queryKey);
  const filtersJson = JSON.stringify(filters);
  const [queryError, setQueryError] = React.useState<Error | null>(null);
  const [generation, setGeneration] = React.useState(0);
  const [isRetrying, setIsRetrying] = React.useState(false);
  // A ref (not just the `isRetrying` state) because `refetch()` must see the
  // CURRENT in-flight status synchronously, even across two calls in the
  // same tick — `isRetrying` state would still read its pre-render value for
  // both calls if they happened inside the same batch.
  const retryingRef = React.useRef(false);

  const query = useQuery<T[]>({
    queryKey,
    queryFn: () => Promise.resolve(queryClient.getQueryData<T[]>(queryKey) ?? []),
    enabled: false,
    meta: persist ? { persist: true } : undefined,
  });

  React.useEffect(() => {
    if (!enabled) return undefined;
    const disposer = createDisposer();
    const adapter = requireStorageAdapter();
    // `error` is `LiveQueryCallback`'s app-owned extension of the
    // StorageAdapter callback shape (relational-adapter.ts's doc comment) —
    // real adapters only ever pass it on a genuine query failure.
    const callback: LiveQueryCallback<T> = (rows, error) => {
      // Clears a retry-in-flight on its first emission, success or failure —
      // harmless (a no-op) for the initial mount subscription, which never
      // set it in the first place.
      if (retryingRef.current) {
        retryingRef.current = false;
        setIsRetrying(false);
      }
      if (error) {
        reportIfSessionExpired(error);
        setQueryError(error instanceof Error ? error : new Error('Failed to load data.'));
        return;
      }
      setQueryError(null);
      queryClient.setQueryData(queryKey, rows);
    };
    const unsubscribe = adapter.subscribeToQuery<T>(
      collection,
      JSON.parse(filtersJson) as QueryFilter[],
      callback,
    );
    disposer.add(unsubscribe);
    return disposer.dispose;
    // `queryKey`/`filters` are plain values rebuilt every render by the
    // caller; their JSON strings are the real identity for this effect (a
    // `$user` transition changes the uid inside both, which is exactly what
    // must tear down the old subscription and open a new one). `generation`
    // is bumped by `refetch()` to force the same teardown-and-reopen cycle
    // on demand.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, collection, queryKeyJson, filtersJson, queryClient, generation]);

  // A failure while offline heals by itself: the browser's `online` event
  // re-opens the subscription (B21e). Only listening while an error is
  // pending keeps the common path free of listeners.
  const hasError = queryError !== null;
  React.useEffect(() => {
    if (!hasError) return undefined;
    const disposer = createDisposer();
    disposer.on(window, 'online', () => {
      setQueryError(null);
      setGeneration((g) => g + 1);
    });
    return disposer.dispose;
  }, [hasError]);

  const refetch = React.useCallback(() => {
    // Bounded: a call while a retry is already in flight is a no-op — see
    // `isRetrying`'s doc comment.
    if (retryingRef.current) return;
    retryingRef.current = true;
    setIsRetrying(true);
    setQueryError(null);
    setGeneration((g) => g + 1);
  }, []);

  const hasData = query.data !== undefined;
  return {
    ...query,
    isError: hasError && !hasData,
    isStale: hasError && hasData,
    error: queryError,
    refetch,
    isRetrying,
  };
}
