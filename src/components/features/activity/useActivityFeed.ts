import * as React from 'react';
import type { ActivityRows } from '@/domain/activity';
import { useEvents } from '@/lib/data/hooks/useEvents';
import { useExpenses } from '@/lib/data/hooks/useExpenses';
import { useGroups } from '@/lib/data/hooks/useGroups';
import { useProfiles } from '@/lib/data/hooks/useProfiles';
import { useSettlements } from '@/lib/data/hooks/useSettlements';

export interface ActivityFeedData {
  /** True once all four collections have a value (cached or fresh). */
  ready: boolean;
  rows: ActivityRows;
  names: Record<string, string>;
  /** A read failed and there is nothing to show. */
  isError: boolean;
  /** A refresh failed but cached rows are showing. */
  isStale: boolean;
  isRetrying: boolean;
  refetch: () => void;
  /** The oldest time any of the four collections was last written to the cache, or `null` when unknown. */
  updatedAt: number | null;
}

/**
 * The feed's reads (F6a): the four collections the viewer can already see, through the existing hooks, plus the
 * names of the people the entries mention. No new query, no write, no schema (spec F6 §4.1). Shared by `/activity`
 * and the dashboard card, so both derive from the same rows.
 */
export function useActivityFeed(uid: string | undefined): ActivityFeedData {
  const expensesQuery = useExpenses(uid);
  const settlementsQuery = useSettlements(uid);
  const eventsQuery = useEvents(uid);
  const groupsQuery = useGroups(uid);

  // Memoized, not a bare `?? []`: a fresh array each render would defeat every memo downstream.
  const rows = React.useMemo<ActivityRows>(
    () => ({
      expenses: expensesQuery.data ?? [],
      settlements: settlementsQuery.data ?? [],
      events: eventsQuery.data ?? [],
      groups: groupsQuery.data ?? [],
    }),
    [expensesQuery.data, settlementsQuery.data, eventsQuery.data, groupsQuery.data],
  );

  const people = React.useMemo(() => {
    const ids = new Set<string>();
    for (const e of rows.expenses ?? []) ids.add(e.createdBy);
    for (const s of rows.settlements ?? []) {
      ids.add(s.createdBy);
      ids.add(s.fromUserId);
      ids.add(s.toUserId);
    }
    for (const e of rows.events ?? []) ids.add(e.createdBy);
    for (const g of rows.groups ?? []) ids.add(g.createdBy);
    return Array.from(ids);
  }, [rows]);
  const profilesQuery = useProfiles(people);
  const names = React.useMemo(() => {
    const map: Record<string, string> = {};
    // A profile with no name stays out of the map: the entry says "Someone", never a raw id.
    for (const row of profilesQuery.data ?? []) if (row.name) map[row.id] = row.name;
    return map;
  }, [profilesQuery.data]);

  const queries = [expensesQuery, settlementsQuery, eventsQuery, groupsQuery];
  const stamps = queries.map((q) => q.dataUpdatedAt).filter((t) => typeof t === 'number' && t > 0);
  const refetchAll = () => {
    for (const q of queries) q.refetch();
  };

  return {
    ready: queries.every((q) => q.data !== undefined),
    rows,
    names,
    isError: queries.some((q) => q.isError),
    isStale: queries.some((q) => q.isStale) || Boolean(profilesQuery.isError),
    isRetrying: queries.some((q) => q.isRetrying),
    refetch: refetchAll,
    updatedAt: stamps.length > 0 ? Math.min(...stamps) : null,
  };
}
