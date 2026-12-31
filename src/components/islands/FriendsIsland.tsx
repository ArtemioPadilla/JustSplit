import * as React from 'react';
import { useStore } from '@nanostores/react';
import { UserAvatar } from '@/components/features/profile/UserAvatar';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/error-state';
import { Skeleton } from '@/components/ui/skeleton';
import { AddFriendForm } from '@/components/features/friends/AddFriendForm';
import { OfflineWriteNotice } from '@/components/features/OfflineWriteNotice';
import { RemoveFriendDialog } from '@/components/features/friends/RemoveFriendDialog';
import { otherUser, partitionFriendships } from '@/domain/friends';
import { useFriends } from '@/lib/data/hooks/useFriends';
import { useProfiles } from '@/lib/data/hooks/useProfiles';
import { useRemoveFriendship } from '@/lib/data/hooks/useRemoveFriendship';
import { useUpdateFriendshipStatus } from '@/lib/data/hooks/useUpdateFriendshipStatus';
import { withBase } from '@/lib/href';
import { refuseIfOffline, writeErrorMessage } from '@/lib/offline-write';
import { useCanWrite, type WriteState } from '@/lib/use-can-write';
import type { Friendship } from '@/schemas/friendship';
import { $user } from '@/stores/auth';
import { notifyError, notifySuccess } from '@/stores/notifications';
import AuthGate from './AuthGate';
import AuthIsland from './AuthIsland';
import ErrorBoundary from './ErrorBoundary';
import { PageContainer } from '@/components/ui/page-container';

type PersonRow = { id: string; name: string | null; avatarUrl: string | null };

function byId(rows: PersonRow[] | undefined): Record<string, PersonRow> {
  const map: Record<string, PersonRow> = {};
  for (const row of rows ?? []) map[row.id] = row;
  return map;
}

/**
 * `/friends`'s route island (plan B13, ADR 0006): `ErrorBoundary >
 * AuthIsland > AuthGate > Content`, the same composition and error/retry
 * handling as `ExpenseListIsland` (plan B9). Mounted `client:only="react"`
 * from `src/pages/friends/index.astro`.
 */
export default function FriendsIsland() {
  return (
    <PageContainer>
      <h1 className="mb-6 font-display text-2xl font-semibold tracking-tight text-foreground">
        Friends
      </h1>
      <ErrorBoundary name="FriendsIsland">
        <AuthIsland>
          <AuthGate>
            <FriendsContent />
          </AuthGate>
        </AuthIsland>
      </ErrorBoundary>
    </PageContainer>
  );
}

function FriendsContent() {
  const user = useStore($user);
  const uid = user?.uid ?? '';
  // Plan B19c (ADR 0015): the page owns ONE connection state and shows ONE sentence for every write
  // control on it (add, accept, reject, cancel, undo, remove).
  const write = useCanWrite();

  const friendsQuery = useFriends(uid || undefined);
  const friendships = React.useMemo(() => friendsQuery.data ?? [], [friendsQuery.data]);

  const otherIds = React.useMemo(() => {
    const ids = new Set<string>();
    for (const f of friendships) {
      const other = otherUser(f, uid);
      if (other) ids.add(other);
    }
    return Array.from(ids);
  }, [friendships, uid]);
  const profilesQuery = useProfiles(otherIds);
  const people = React.useMemo(() => byId(profilesQuery.data), [profilesQuery.data]);

  const isError = Boolean(friendsQuery.isError || profilesQuery.isError);
  const isRetrying = Boolean(friendsQuery.isRetrying || profilesQuery.isFetching);
  function handleRetry() {
    friendsQuery.refetch();
    void profilesQuery.refetch();
  }

  if (isError) {
    return (
      <ErrorState
        title="Something went wrong loading your friends"
        hint='Please try again in a moment. If this keeps happening, you can report it with the "Report an issue" button.'
        action={
          <Button type="button" onClick={handleRetry} disabled={isRetrying} aria-busy={isRetrying}>
            Retry
          </Button>
        }
      />
    );
  }

  if (friendsQuery.data === undefined) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  const partitioned = partitionFriendships(friendships, uid);
  const selfEmail = user?.email ?? null;

  return (
    <div className="flex flex-col gap-10">
      <OfflineWriteNotice write={write} />
      <AddFriendForm uid={uid} selfEmail={selfEmail} write={write} />
      <p className="-mt-6 text-sm text-muted-foreground">
        Someone not on JustSplit yet?{' '}
        <a
          href={withBase('/invites/')}
          className="font-medium text-foreground underline underline-offset-4 hover:text-primary"
        >
          Invite friends &amp; family
        </a>
      </p>

      {partitioned.received.length > 0 && (
        <section aria-labelledby="friend-requests-heading" className="flex flex-col gap-3">
          <h2 id="friend-requests-heading" className="text-lg font-semibold text-foreground">
            Friend requests
          </h2>
          <ul className="flex flex-col gap-3">
            {partitioned.received.map((f) => {
              const id = otherUser(f, uid);
              if (!id) return null;
              return (
                <ReceivedRequestRow
                  key={f.id}
                  friendship={f}
                  person={people[id]}
                  otherId={id}
                  write={write}
                />
              );
            })}
          </ul>
        </section>
      )}

      <section aria-labelledby="friends-heading" className="flex flex-col gap-3">
        <h2 id="friends-heading" className="text-lg font-semibold text-foreground">
          Friends ({partitioned.accepted.length})
        </h2>
        {partitioned.accepted.length === 0 ? (
          <EmptyState
            title="No friends yet"
            description="Add a friend by email above to get started."
          />
        ) : (
          <ul className="flex flex-col gap-3">
            {partitioned.accepted.map((f) => {
              const id = otherUser(f, uid);
              if (!id) return null;
              return (
                <FriendRow
                  key={f.id}
                  friendship={f}
                  person={people[id]}
                  otherId={id}
                  write={write}
                />
              );
            })}
          </ul>
        )}
      </section>

      {partitioned.sent.length > 0 && (
        <section aria-labelledby="sent-requests-heading" className="flex flex-col gap-3">
          <h2 id="sent-requests-heading" className="text-lg font-semibold text-foreground">
            Sent requests
          </h2>
          <ul className="flex flex-col gap-3">
            {partitioned.sent.map((f) => {
              const id = otherUser(f, uid);
              if (!id) return null;
              return (
                <SentRequestRow
                  key={f.id}
                  friendship={f}
                  person={people[id]}
                  otherId={id}
                  write={write}
                />
              );
            })}
          </ul>
        </section>
      )}

      {partitioned.declined.length > 0 && (
        <section aria-labelledby="declined-requests-heading" className="flex flex-col gap-3">
          <h2 id="declined-requests-heading" className="text-lg font-semibold text-foreground">
            Declined requests
          </h2>
          <ul className="flex flex-col gap-3">
            {partitioned.declined.map((f) => {
              const id = otherUser(f, uid);
              if (!id) return null;
              return (
                <DeclinedRequestRow
                  key={f.id}
                  friendship={f}
                  person={people[id]}
                  otherId={id}
                  write={write}
                />
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

function PersonBadge({ person }: { person: PersonRow | undefined }) {
  const name = person?.name ?? 'Unknown';
  return (
    <div className="flex items-center gap-3">
      <UserAvatar
        src={person?.avatarUrl}
        name={name}
        alt=""
        className="h-9 w-9"
        fallbackClassName="text-xs"
      />
      <span className="font-medium text-foreground">{name}</span>
    </div>
  );
}

interface RowProps {
  friendship: Friendship;
  person: PersonRow | undefined;
  otherId: string;
  /** The page's connection state (one sentence for every row). */
  write: WriteState;
}

/** Recipient-only in practice: this row only ever renders for a request where `f.requestedBy !== uid` (`partitionFriendships`'s "received" bucket) — `friendships_update`'s RLS + `guard_friendships` are the actual authority (CLAUDE.md rule 8), this is UX only. */
function ReceivedRequestRow({ friendship, person, otherId, write }: RowProps) {
  const updateStatus = useUpdateFriendshipStatus();
  const [pendingAction, setPendingAction] = React.useState<'accepted' | 'rejected' | null>(null);

  async function handle(status: 'accepted' | 'rejected') {
    if (refuseIfOffline()) return;
    setPendingAction(status);
    try {
      await updateStatus.mutateAsync({ id: friendship.id, status });
      notifySuccess(status === 'accepted' ? 'Friend request accepted' : 'Friend request declined');
    } catch (error) {
      notifyError(writeErrorMessage(error, 'Could not update this request'));
    } finally {
      setPendingAction(null);
    }
  }

  return (
    <li className="flex items-center justify-between gap-4 rounded-md border border-border px-4 py-3">
      <PersonBadge person={person ?? { id: otherId, name: null, avatarUrl: null }} />
      <div className="flex gap-2">
        <Button
          type="button"
          onClick={() => handle('accepted')}
          disabled={updateStatus.isPending}
          aria-busy={pendingAction === 'accepted'}
          {...write.blocked}
        >
          Accept
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => handle('rejected')}
          disabled={updateStatus.isPending}
          aria-busy={pendingAction === 'rejected'}
          {...write.blocked}
        >
          Reject
        </Button>
      </div>
    </li>
  );
}

function FriendRow({ friendship, person, otherId, write }: RowProps) {
  const name = person?.name ?? 'Unknown';
  return (
    <li className="flex items-center justify-between gap-4 rounded-md border border-border px-4 py-3">
      <a
        href={withBase(`/friends/${otherId}`)}
        className="flex items-center gap-3 rounded-md focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={name}
      >
        <PersonBadge person={person ?? { id: otherId, name: null, avatarUrl: null }} />
      </a>
      <RemoveFriendDialog friendshipId={friendship.id} name={name} write={write} />
    </li>
  );
}

/** Cancel = the requester deletes the pending row (plan B13) — this row only ever renders in the "sent" bucket (`f.requestedBy === uid`). */
function SentRequestRow({ friendship, person, write }: RowProps) {
  const removeFriendship = useRemoveFriendship();

  async function handleCancel() {
    if (refuseIfOffline()) return;
    try {
      await removeFriendship.mutateAsync(friendship.id);
      notifySuccess('Friend request canceled');
    } catch (error) {
      notifyError(writeErrorMessage(error, 'Could not cancel this request'));
    }
  }

  return (
    <li className="flex items-center justify-between gap-4 rounded-md border border-border px-4 py-3">
      <PersonBadge person={person} />
      <Button
        type="button"
        variant="outline"
        onClick={handleCancel}
        disabled={removeFriendship.isPending}
        aria-busy={removeFriendship.isPending}
        {...write.blocked}
      >
        Cancel
      </Button>
    </li>
  );
}

/**
 * Recipient-only (coordinator review, B13 follow-up: `partitionFriendships`'s
 * `declined` bucket only ever contains rows the CALLER declined). Reject
 * stays a recipient-only `status` update (per the plan, `guard_friendships`
 * is the actual authority) rather than a delete, so the row still exists
 * and still blocks a fresh request for this pair (`friendships_pair_uniq`
 * has no partial predicate, ADR 0006) — Undo is what actually frees it, by
 * deleting the row (never a status change; `friendships_delete` allows
 * either party). The requester never sees any of this: their own view of a
 * rejected row has no bucket at all (recipient privacy).
 */
function DeclinedRequestRow({ friendship, person, write }: RowProps) {
  const removeFriendship = useRemoveFriendship();

  async function handleUndo() {
    if (refuseIfOffline()) return;
    try {
      await removeFriendship.mutateAsync(friendship.id);
      notifySuccess('Declined request removed');
    } catch (error) {
      notifyError(writeErrorMessage(error, 'Could not remove this request'));
    }
  }

  return (
    <li className="flex items-center justify-between gap-4 rounded-md border border-border px-4 py-3">
      <PersonBadge person={person} />
      <Button
        type="button"
        variant="outline"
        onClick={handleUndo}
        disabled={removeFriendship.isPending}
        aria-busy={removeFriendship.isPending}
        {...write.blocked}
      >
        Undo
      </Button>
    </li>
  );
}
