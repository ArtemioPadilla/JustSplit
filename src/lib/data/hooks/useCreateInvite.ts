import { useMutation, useQueryClient } from '@tanstack/react-query';
import * as invitesRepo from '../repos/invites';

/**
 * F10b: `/invites`' "Create invitation". The mutation's result carries the code and link, which exist only
 * here and in the page state that shows them once; nothing is put in the query cache (the cache is persisted
 * to IndexedDB, and a code must never be).
 */
export function useCreateInvite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: invitesRepo.CreateInviteInput) => invitesRepo.create(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['invites'] });
    },
  });
}
