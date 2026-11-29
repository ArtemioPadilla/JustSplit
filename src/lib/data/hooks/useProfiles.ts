import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { PublicProfileRow } from '../client';
import * as profilesRepo from '../repos/profiles';

const ONE_HOUR_MS = 60 * 60 * 1000;

const profileKey = (id: string) => ['profile', id] as const;

/**
 * Other users' names/avatars (plan B5a) — friends list, group members, event
 * members, expense/settlement participants, CSV export. A sorted,
 * de-duplicated id list keeps the query key stable across re-renders that
 * pass the "same" ids in a different order, and a long `staleTime` matches
 * how rarely a name/avatar changes relative to expense data.
 *
 * A page's collections resolve at different times, so the id set grows and the
 * list key changes; each resolved row is also cached under `['profile', id]`
 * and the fetch only asks the server for ids not yet known (B21k), so a growing
 * set no longer re-downloads every name it already has.
 */
export function useProfiles(ids: string[]) {
  const client = useQueryClient();
  const sorted = Array.from(new Set(ids)).sort();
  return useQuery({
    queryKey: ['profiles', sorted],
    queryFn: async () => {
      const known = new Map<string, PublicProfileRow>();
      const missing: string[] = [];
      for (const id of sorted) {
        const row = client.getQueryData<PublicProfileRow>(profileKey(id));
        if (row) known.set(id, row);
        else missing.push(id);
      }
      if (missing.length > 0) {
        for (const row of await profilesRepo.byIds(missing)) {
          client.setQueryData(profileKey(row.id), row, { updatedAt: Date.now() });
          known.set(row.id, row);
        }
      }
      return sorted.flatMap((id) => {
        const row = known.get(id);
        return row ? [row] : [];
      });
    },
    enabled: sorted.length > 0,
    staleTime: ONE_HOUR_MS,
    // Persisted so an offline reload can still name people (ADR 0015, B21e).
    meta: { persist: true },
  });
}
