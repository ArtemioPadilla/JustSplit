import { useQuery } from '@tanstack/react-query';
import * as invitesRepo from '../repos/invites';

/** Under the `['invites']` prefix, so creating or turning off any invitation refreshes it (F2c). */
export const groupLinksKey = (groupId: string) => ['invites', 'group', groupId] as const;

/**
 * The links of one group, for its admins (F2c; RLS shows an admin every link of the group, not only their
 * own). `enabled` is the viewer being an admin: for anyone else the table would answer with nothing, and
 * asking is pointless. Persisted like the other invite queries, so the list renders offline from the cache.
 * What a link is (never its code) is all that is stored: the code exists only in the dialog that made it.
 */
export function useGroupLinks(groupId: string, enabled: boolean) {
  return useQuery({
    queryKey: groupLinksKey(groupId),
    queryFn: () => invitesRepo.listGroupLinks(groupId),
    enabled,
    // Someone using a link changes it without this page: show the cache, but always ask again on open.
    staleTime: 0,
    refetchOnMount: 'always',
    meta: { persist: true },
  });
}
