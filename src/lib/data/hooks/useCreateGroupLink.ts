import { useMutation, useQueryClient } from '@tanstack/react-query';
import * as invitesRepo from '../repos/invites';

/**
 * F2c: the group page's "Create link". Like `useCreateInvite`, the result (code and link) lives only in the
 * dialog state that shows it once; nothing is put in the query cache, which is persisted to IndexedDB.
 * Invalidating `['invites']` refreshes the group's links, the quota and `/invites`.
 */
export function useCreateGroupLink() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      groupId,
      input,
    }: {
      groupId: string;
      input: invitesRepo.CreateGroupLinkInput;
    }) => invitesRepo.createGroupLink(groupId, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['invites'] });
    },
  });
}
