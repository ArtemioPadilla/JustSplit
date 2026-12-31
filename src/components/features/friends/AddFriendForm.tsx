import * as React from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { useSendFriendRequest } from '@/lib/data/hooks/useSendFriendRequest';
import { FriendshipAlreadyExistsError } from '@/lib/data/repos/friendships';
import { LookupRateLimitedError } from '@/lib/data/repos/profiles';
import { OfflineWriteNotice } from '@/components/features/OfflineWriteNotice';
import { withBase } from '@/lib/href';
import { refuseIfOffline, writeErrorMessage } from '@/lib/offline-write';
import { useCanWrite, type WriteState } from '@/lib/use-can-write';
import { cn } from '@/lib/utils';
import { AddFriendFormValuesSchema, type AddFriendFormValues } from '@/schemas/friend-request-form';
import { notifyError, notifySuccess } from '@/stores/notifications';

export interface AddFriendFormProps {
  uid: string;
  /** The signed-in user's own email, for the local self-request refusal — `null` while the session hasn't resolved one yet (the check is then simply skipped, same as it not matching). */
  selfEmail: string | null;
  /**
   * The page's connection state (plan B19c, ADR 0015). A page that shows one
   * sentence for all its write controls passes its own; standing alone the form
   * reads the connection itself and shows its own sentence.
   */
  write?: WriteState;
}

/**
 * The `/friends` add-by-email form (plan B13, ADR 0006). Exact email only,
 * through `useSendFriendRequest` (→ `find_profile_by_email` against
 * `auth.users`) — no partial/name search, no directory (dropped, ADR 0006).
 *
 * Privacy (user enumeration is inherent to "does this email have an
 * account?"): no avatar/name preview before sending either outcome; a
 * registered email creates the pending friendship directly; an
 * unregistered one points at /invites (F10b: JustSplit is invite-only), with
 * nothing about the address stored or sent. Past the server-side lookup
 * limit (plan B2d, ADR 0013) a fixed inline sentence is shown instead.
 */
export function AddFriendForm({ uid, selfEmail, write: pageWrite }: AddFriendFormProps) {
  const ownWrite = useCanWrite();
  const write = pageWrite ?? ownWrite;
  const form = useForm<AddFriendFormValues>({
    resolver: zodResolver(AddFriendFormValuesSchema),
    defaultValues: { email: '' },
  });
  const sendRequest = useSendFriendRequest();
  const [invite, setInvite] = React.useState<{ email: string } | null>(null);
  const [rateLimited, setRateLimited] = React.useState(false);

  async function handleValid(values: AddFriendFormValues) {
    setInvite(null);
    setRateLimited(false);
    // Local check, no RPC call (spec): refuse before ever looking anything up.
    if (selfEmail && values.email === selfEmail.trim().toLowerCase()) {
      form.setError('email', { message: "You can't send a friend request to your own email." });
      return;
    }
    try {
      const result = await sendRequest.mutateAsync({ uid, email: values.email });
      if (result.kind === 'sent') {
        notifySuccess('Friend request sent');
        form.reset();
      } else {
        setInvite({ email: values.email });
      }
    } catch (error) {
      if (error instanceof LookupRateLimitedError) {
        // Inline and persistent (not a toast that vanishes): it explains why
        // the button seems dead, and never shows the limit or raw error text.
        setRateLimited(true);
      } else if (error instanceof FriendshipAlreadyExistsError) {
        notifyError('You already have a request or friendship with this person');
      } else {
        notifyError(
          writeErrorMessage(error, 'Could not send this friend request. Please try again.'),
        );
      }
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Form {...form}>
        <form
          onSubmit={(event) => {
            if (refuseIfOffline(event)) return;
            return form.handleSubmit(handleValid)(event);
          }}
          noValidate
          className="flex flex-wrap items-end gap-3"
        >
          <FormField
            control={form.control}
            name="email"
            render={({ field }) => (
              <FormItem className="min-w-64 flex-1">
                <FormLabel htmlFor="add-friend-email">Add a friend by email</FormLabel>
                <FormControl>
                  <Input
                    id="add-friend-email"
                    type="email"
                    placeholder="friend@example.com"
                    {...field}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <Button
            type="submit"
            disabled={sendRequest.isPending}
            aria-busy={sendRequest.isPending}
            {...write.blocked}
          >
            Send request
          </Button>
        </form>
      </Form>
      {!pageWrite && <OfflineWriteNotice write={write} />}

      {rateLimited && (
        <p role="alert" className="text-sm text-destructive">
          You&apos;ve looked up a lot of emails recently. Please try again in a while.
        </p>
      )}

      {invite && <InvitePanel />}
    </div>
  );
}

/**
 * The unregistered-email path (plan B13, ADR 0006 "new"; changed by F10b, ADR 0032). JustSplit is invite-only,
 * so the old "send them the sign-up page" would lead nowhere. Instead this points at `/invites`, where a
 * personal, single-use link can be made. Nothing about the address is stored or sent: JustSplit never keeps
 * the invitee's email (the optional "only for this email" lock on /invites is the inviter's own choice).
 */
function InvitePanel() {
  return (
    <div
      role="status"
      className="flex flex-col gap-2 rounded-md border border-border bg-muted px-4 py-3 text-sm"
    >
      <p>No JustSplit account uses that email.</p>
      <p>
        JustSplit is invite-only for now. You can invite them with a personal link that connects you
        as friends when they join.
      </p>
      <div>
        <a
          href={withBase('/invites/')}
          className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'min-h-11 sm:min-h-9')}
        >
          Create an invitation
        </a>
      </div>
    </div>
  );
}
