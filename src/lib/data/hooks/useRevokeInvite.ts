import { useMutation, useQueryClient } from '@tanstack/react-query';
import * as invitesRepo from '../repos/invites';

/** F10b: "Turn off" on one unused invitation. Returns it to the creator's count once the list refetches. */
export function useRevokeInvite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => invitesRepo.revoke(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['invites'] });
    },
  });
}
