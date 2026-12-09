import { useQuery } from '@tanstack/react-query';
import * as invitesRepo from '../repos/invites';

export const invitesKey = (uid: string | undefined) => ['invites', uid] as const;

/**
 * The signed-in user's own invitations (F10b, spec F10 §3.3, §5). A plain query, not a live one: the table is
 * written only by this person (and by the sign-up hook when someone uses a code, which a refetch on focus
 * picks up). Persisted, so `/invites` lists from the cache while offline (ADR 0015); the cache is per user
 * and wiped on sign-out like every other persisted query.
 */
export function useInvites(uid: string | undefined) {
  return useQuery({
    queryKey: invitesKey(uid),
    queryFn: () => invitesRepo.list(),
    enabled: Boolean(uid),
    // What happened to an invitation (a friend confirmed, a link was used) changes without this page: show the
    // cache at once, but always ask again when the page opens.
    staleTime: 0,
    refetchOnMount: 'always',
    meta: { persist: true },
  });
}

/**
 * "N of M invitations left", as the server counts it. Persisted like the list, so it reads offline. Refetched
 * with the list: both share the `['invites']` prefix the create and turn-off mutations invalidate.
 */
export function useInviteQuota(uid: string | undefined) {
  return useQuery({
    queryKey: ['invites', 'quota', uid] as const,
    queryFn: () => invitesRepo.quota(),
    enabled: Boolean(uid),
    staleTime: 0,
    refetchOnMount: 'always',
    meta: { persist: true },
  });
}
