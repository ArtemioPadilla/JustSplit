import * as React from 'react';
import { OfflineWriteNotice } from '@/components/features/OfflineWriteNotice';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { formatInviteDay, inviteStatus } from '@/domain/invites';
import { useGroupLinks } from '@/lib/data/hooks/useGroupLinks';
import { useRevokeInvite } from '@/lib/data/hooks/useRevokeInvite';
import { writeErrorMessage } from '@/lib/offline-write';
import { useSharedWrite, type WriteState } from '@/lib/use-can-write';
import { notifyError, notifySuccess } from '@/stores/notifications';
import type { AppInvite } from '@/schemas/invite';

export interface GroupLinksProps {
  groupId: string;
  /** The signed-in viewer, to say "you". */
  uid: string;
  /** Live names by userId, as `MembersSection` has them. */
  names: Record<string, string>;
  /** The page's connection state (ADR 0015); standing alone, the list reads it and shows its own sentence. */
  write?: WriteState;
}

/**
 * The group's "Invite links" (F2c, spec F2 §3.1), rendered for admins only: the parent decides, and RLS
 * answers an ordinary member with no rows anyway.
 *
 * Only links that still work are listed (not turned off, not expired, not used up). That is a choice: a link
 * that cannot be used needs nothing from an admin, and a page about members is not the place for a history
 * (`/invites` keeps every status for the person who made them). The link text is never here: only its hash
 * is stored, so a lost link is turned off and made again.
 */
export function GroupLinks({ groupId, uid, names, write: pageWrite }: GroupLinksProps) {
  const { write, owned } = useSharedWrite(pageWrite);
  const query = useGroupLinks(groupId, true);
  const revoke = useRevokeInvite();

  async function handleRevoke(id: string) {
    try {
      await revoke.mutateAsync(id);
      notifySuccess('Link turned off');
    } catch (error) {
      notifyError(writeErrorMessage(error, "Couldn't turn this link off. Please try again."));
    }
  }

  return (
    <>
      <GroupLinksList
        headingId={`links-${groupId}`}
        links={query.data}
        isError={query.isError}
        uid={uid}
        names={names}
        write={write}
        onRevoke={handleRevoke}
        busyId={revoke.isPending ? revoke.variables : undefined}
      />
      {owned && <OfflineWriteNotice write={write} />}
    </>
  );
}

export interface GroupLinksListProps {
  headingId: string;
  /** `undefined` until the first answer (or when there is none and the query failed). */
  links: AppInvite[] | undefined;
  isError: boolean;
  uid: string;
  names: Record<string, string>;
  write: WriteState;
  onRevoke: (id: string) => Promise<void>;
  /** A turn-off is in flight for this link. */
  busyId?: string;
  /** The clock, for fixtures; the page reads it once on mount. */
  now?: Date;
}

/** The list over plain data, so `/showcase` can render it over fixtures with no query client. */
export function GroupLinksList({
  headingId,
  links,
  isError,
  uid,
  names,
  write,
  onRevoke,
  busyId,
  now: fixedNow,
}: GroupLinksListProps) {
  const [mountedAt] = React.useState(() => new Date());
  const now = fixedNow ?? mountedAt;
  const usable = (links ?? []).filter((link) => inviteStatus(link, now) === 'waiting');

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-sm font-medium text-muted-foreground">
        Invite links
      </h3>
      {links === undefined ? (
        isError ? (
          <p className="text-sm text-muted-foreground">
            We couldn&apos;t load the invite links. Please try again in a moment.
          </p>
        ) : (
          <div className="flex flex-col gap-2" aria-busy="true">
            <Skeleton className="h-16 w-full" />
          </div>
        )
      ) : usable.length === 0 ? (
        <div className="rounded-md border border-dashed border-border px-4 py-3 text-sm text-muted-foreground">
          <p>No active links.</p>
          <p>Create one to invite people to this group without adding them one by one.</p>
        </div>
      ) : (
        <ul aria-label="Invite links" className="flex flex-col gap-2">
          {usable.map((link) => (
            <GroupLinkRow
              key={link.id}
              link={link}
              now={now}
              creator={link.createdBy === uid ? 'you' : creatorName(link, names)}
              write={write}
              onRevoke={onRevoke}
              busy={busyId === link.id}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function creatorName(link: AppInvite, names: Record<string, string>): string {
  return (link.createdBy && names[link.createdBy]) || 'someone who is no longer an admin';
}

interface GroupLinkRowProps {
  link: AppInvite;
  now: Date;
  creator: string;
  write: WriteState;
  onRevoke: (id: string) => Promise<void>;
  busy: boolean;
}

/** Asks once before turning a link off, like a row on `/invites`: the link is already out in the world. */
function GroupLinkRow({ link, now, creator, write, onRevoke, busy }: GroupLinkRowProps) {
  const [confirming, setConfirming] = React.useState(false);
  const turnOffRef = React.useRef<HTMLButtonElement>(null);
  const refocus = React.useRef(false);
  // The confirm buttons unmount when the admin keeps the link; put focus back where they were.
  React.useEffect(() => {
    if (!confirming && refocus.current) {
      refocus.current = false;
      turnOffRef.current?.focus();
    }
  }, [confirming]);

  // Rows share the visible text "Turn off", so the accessible name says which one.
  const turnOff = `Turn off link created ${formatInviteDay(link.createdAt, now)} by ${creator}`;

  async function confirm() {
    if (!write.canWrite) return;
    await onRevoke(link.id);
    setConfirming(false);
  }

  return (
    <li className="flex flex-col gap-3 rounded-md border border-border px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 space-y-0.5">
        <p className="font-medium text-foreground wrap-anywhere">
          Created by {creator}
          {link.label ? ` · ${link.label}` : ''}
        </p>
        <p className="text-muted-foreground">
          {link.uses} of {link.maxUses} used · until {formatInviteDay(link.expiresAt, now)}
        </p>
      </div>
      {confirming ? (
        <div className="flex flex-col gap-2 sm:items-end">
          <p className="text-foreground">Turn off this link? It stops working right away.</p>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="destructive"
              className="min-h-11"
              onClick={() => void confirm()}
              aria-label={`Yes, ${turnOff.charAt(0).toLowerCase()}${turnOff.slice(1)}`}
              aria-busy={busy || undefined}
              {...write.blocked}
            >
              Yes, turn off
            </Button>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => {
                refocus.current = true;
                setConfirming(false);
              }}
            >
              Keep it
            </Button>
          </div>
        </div>
      ) : (
        <Button
          ref={turnOffRef}
          type="button"
          variant="outline"
          className="min-h-11 shrink-0"
          aria-label={turnOff}
          onClick={() => {
            if (write.canWrite) setConfirming(true);
          }}
          {...write.blocked}
        >
          Turn off
        </Button>
      )}
    </li>
  );
}
