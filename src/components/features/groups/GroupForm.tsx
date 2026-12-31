import * as React from 'react';
import { useStore } from '@nanostores/react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ErrorState } from '@/components/ui/error-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { acceptedFriendIds } from '@/domain/friends';
import {
  MAX_GROUP_DESCRIPTION_LENGTH,
  MAX_GROUP_MEMBERS,
  MAX_GROUP_NAME_LENGTH,
  buildCreateGroupInput,
} from '@/domain/groups';
import { useCreateGroup } from '@/lib/data/hooks/useCreateGroup';
import { useFriends } from '@/lib/data/hooks/useFriends';
import { useProfiles } from '@/lib/data/hooks/useProfiles';
import { OfflineWriteNotice } from '@/components/features/OfflineWriteNotice';
import { withBase } from '@/lib/href';
import { refuseIfOffline, writeErrorMessage } from '@/lib/offline-write';
import { newRowId } from '@/lib/new-id';
import { useCanWrite } from '@/lib/use-can-write';
import { $preferredCurrency } from '@/stores/preferences';
import { $profile, $user } from '@/stores/auth';
import { notifyError, notifySuccess } from '@/stores/notifications';

/**
 * `/groups/new`'s create form (plan B12, risk:high). Members are picked
 * from ACCEPTED friends only (B13's model: the `expense_groups_insert` RLS
 * check and `guard_expense_groups` reject anyone else) — there is no
 * free-text "add a member" input, same "registered users only" rule
 * `ParticipantPicker` (B10) already applies. The payload itself is built
 * by `domain/groups.ts#buildCreateGroupInput` (its own test coverage);
 * this component is the wiring: the candidate list, `maxMembers`
 * enforcement, and the create/redirect/error handling.
 */
export function GroupForm() {
  const user = useStore($user);
  const profile = useStore($profile);
  const preferredCurrency = useStore($preferredCurrency);
  const uid = user?.uid ?? '';

  const friendsQuery = useFriends(uid || undefined);
  const friendIds = React.useMemo(
    () => (friendsQuery.data ? acceptedFriendIds(friendsQuery.data, uid) : []),
    [friendsQuery.data, uid],
  );
  const profilesQuery = useProfiles(friendIds);
  const candidates = React.useMemo(
    () => (profilesQuery.data ?? []).map((p) => ({ id: p.id, name: p.name ?? 'Unknown' })),
    [profilesQuery.data],
  );

  const [name, setName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);
  const [formError, setFormError] = React.useState<string | null>(null);

  // F10b (spec F10 §3.4): the first-join card links to `/groups/new?with=<inviter id>`. Pre-select that person once
  // the friend list has loaded, and only if they really are one of the caller's accepted friends (a candidate).
  // The URL is a hint, never authorization: the RLS insert check still decides who can be a member.
  const withApplied = React.useRef(false);
  React.useEffect(() => {
    if (withApplied.current || candidates.length === 0) return;
    withApplied.current = true;
    const wanted = new URLSearchParams(window.location.search).get('with');
    if (wanted && candidates.some((c) => c.id === wanted)) setSelectedIds([wanted]);
  }, [candidates]);

  // Plan B19c (ADR 0015): with no connection Create is blocked and explained; what was typed stays put.
  const write = useCanWrite();
  const createGroup = useCreateGroup();
  // One id for this form's life: a retry after a lost response is the same group, not a second one (plan B21f).
  const [groupId] = React.useState(newRowId);

  function toggle(id: string, checked: boolean) {
    setSelectedIds((prev) =>
      checked ? [...prev, id] : prev.filter((existing) => existing !== id),
    );
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (refuseIfOffline()) return;
    setFormError(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError('Please enter a group name.');
      return;
    }
    // Mirrors expense_groups_text_bounds (migration 018): said plainly here, not as a constraint error.
    if (trimmedName.length > MAX_GROUP_NAME_LENGTH) {
      setFormError(`Keep the group name to ${MAX_GROUP_NAME_LENGTH} characters or fewer.`);
      return;
    }
    if (description.trim().length > MAX_GROUP_DESCRIPTION_LENGTH) {
      setFormError(`Keep the description to ${MAX_GROUP_DESCRIPTION_LENGTH} characters or fewer.`);
      return;
    }
    // Enforced client-side (plan B12: "enforce maxMembers in the form") —
    // the creator counts as one of the group's members.
    if (selectedIds.length + 1 > MAX_GROUP_MEMBERS) {
      setFormError(`A group can have at most ${MAX_GROUP_MEMBERS} members.`);
      return;
    }

    const namesById = new Map(candidates.map((c) => [c.id, c.name]));
    const input = buildCreateGroupInput({
      name: trimmedName,
      description: description.trim() || undefined,
      currency: preferredCurrency,
      creator: { userId: uid, displayName: profile?.name ?? user?.displayName ?? 'Unknown' },
      invitees: selectedIds.map((id) => ({
        userId: id,
        displayName: namesById.get(id) ?? 'Unknown',
      })),
      now: new Date().toISOString(),
    });

    try {
      const created = await createGroup.mutateAsync({ ...input, id: groupId });
      // afterNavigation: true — location.assign() below is a full page
      // load in this static MPA that would otherwise discard this toast
      // before it renders (plan B17b amendment, ADR 0008).
      notifySuccess('Group created', { afterNavigation: true });
      window.location.assign(withBase(`/groups/${created.id}`));
    } catch (error) {
      notifyError(writeErrorMessage(error, 'Could not create this group'));
    }
  }

  if (friendsQuery.isError) {
    return (
      <ErrorState
        title="Something went wrong loading your friends"
        hint='Please try again in a moment. If this keeps happening, you can report it with the "Report an issue" button.'
        action={
          <Button
            type="button"
            onClick={() => friendsQuery.refetch()}
            disabled={friendsQuery.isRetrying}
            aria-busy={friendsQuery.isRetrying}
          >
            Retry
          </Button>
        }
      />
    );
  }

  if (friendsQuery.data === undefined) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <Label htmlFor="group-form-name">Group name</Label>
        <Input
          id="group-form-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g., Roommates"
        />
      </div>

      <div className="flex flex-col gap-1">
        <Label htmlFor="group-form-description">Description (optional)</Label>
        <Textarea
          id="group-form-description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Add any details about the group"
          rows={3}
        />
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium text-foreground">Members</legend>
        {candidates.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Add a friend first — members are picked from your accepted friends.
          </p>
        ) : (
          candidates.map((candidate) => (
            <label
              key={candidate.id}
              className="flex cursor-pointer items-center gap-2 text-sm text-foreground"
            >
              <Checkbox
                checked={selectedIds.includes(candidate.id)}
                onCheckedChange={(checked) => toggle(candidate.id, checked === true)}
                aria-label={candidate.name}
              />
              {candidate.name}
            </label>
          ))
        )}
      </fieldset>

      {formError && (
        <p role="alert" className="text-sm text-destructive">
          {formError}
        </p>
      )}

      <OfflineWriteNotice write={write} />
      <Button
        type="submit"
        disabled={createGroup.isPending}
        aria-busy={createGroup.isPending}
        {...write.blocked}
      >
        Create group
      </Button>
    </form>
  );
}
