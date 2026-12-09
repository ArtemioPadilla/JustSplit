import * as React from 'react';
import { Button } from '@/components/ui/button';
import { withBase } from '@/lib/href';
import { formatInviteDay, inviteStatus, type InviteStatus } from '@/domain/invites';
import type { AppInvite } from '@/schemas/invite';
import type { WriteState } from '@/lib/use-can-write';
import { cn } from '@/lib/utils';

export interface InviteRowProps {
  invite: AppInvite;
  now: Date;
  /** The page's connection state: one sentence for every write control (ADR 0015). */
  write: WriteState;
  /** Turns the invitation off. The row asks once before calling it. */
  onRevoke: (id: string) => Promise<void> | void;
  /** "Create a new one" on an expired row: the page starts its form from this label. */
  onCreateAnother?: (label: string) => void;
  /** A revoke is in flight for this row. */
  busy?: boolean;
}

/** A group link's status (F2c): counts in place of the friend wording, which does not apply to it. */
function groupStatusSentence(status: InviteStatus, invite: AppInvite, now: Date): string {
  const count = `${invite.uses} of ${invite.maxUses} used`;
  switch (status) {
    case 'waiting':
      return `${count} · expires ${formatInviteDay(invite.expiresAt, now)}`;
    case 'joined':
    case 'used':
      return `Used up · ${count}`;
    case 'expired':
      return `Expired ${formatInviteDay(invite.expiresAt, now)}`;
    case 'turned-off':
      return 'Turned off';
  }
}

function statusSentence(status: InviteStatus, invite: AppInvite, now: Date): string {
  if (invite.groupId) return groupStatusSentence(status, invite, now);
  switch (status) {
    case 'waiting':
      return `Waiting · expires ${formatInviteDay(invite.expiresAt, now)}`;
    case 'joined':
      // The people are rendered as links next to this text; see the component.
      return "Joined · you're now friends with";
    case 'used':
      // Someone signed up and has not confirmed their email yet (or the friendship was removed since).
      return 'Used · waiting for them to confirm their email';
    case 'expired':
      return `Expired ${formatInviteDay(invite.expiresAt, now)}`;
    case 'turned-off':
      return 'Turned off';
  }
}

/**
 * One invitation in "Your invitations" (F10b, spec F10 §3.3, §3.5). A list item whose status is a sentence,
 * never colour alone. "Turn off" names the invitation and asks once before it acts (the link is already out
 * in the world, and a mis-tap should not end it); a blocked write (offline) stays focusable and described.
 */
export function InviteRow({ invite, now, write, onRevoke, onCreateAnother, busy }: InviteRowProps) {
  const [confirming, setConfirming] = React.useState(false);
  const turnOffRef = React.useRef<HTMLButtonElement>(null);
  const status = inviteStatus(invite, now);
  const created = formatInviteDay(invite.createdAt, now);
  // A group link is named by its group; the label (only admins see it) stays as a second line (F2c).
  const groupTitle = invite.groupId ? `Link to ${invite.groupName ?? 'a group'}` : null;
  const name = groupTitle ?? invite.label ?? `Invitation from ${created}`;
  const groupName = invite.groupName ?? 'a group';
  // What the buttons name: rows share the visible text "Turn off", so the accessible name says which one.
  const what = invite.groupId
    ? `link to ${groupName} created on ${created}`
    : invite.label
      ? `invitation for ${invite.label}`
      : `invitation created on ${created}`;

  function ask() {
    if (!write.canWrite) return;
    setConfirming(true);
  }

  // The confirm buttons unmount when the person keeps the invitation; put focus back where they were.
  const refocus = React.useRef(false);
  React.useEffect(() => {
    if (!confirming && refocus.current) {
      refocus.current = false;
      turnOffRef.current?.focus();
    }
  }, [confirming]);

  function keep() {
    refocus.current = true;
    setConfirming(false);
  }

  async function confirm() {
    if (!write.canWrite) return;
    await onRevoke(invite.id);
    setConfirming(false);
  }

  return (
    <li
      data-invite-status={status}
      className={cn(
        'flex flex-col gap-3 rounded-lg border border-border bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between',
      )}
    >
      <div className="min-w-0 space-y-0.5">
        <p className="truncate font-medium text-foreground">{name}</p>
        <p className="text-sm text-muted-foreground">
          {statusSentence(status, invite, now)}
          {status === 'joined' &&
            !invite.groupId &&
            invite.joined.map((who, index) => (
              <React.Fragment key={who.userId}>
                {index > 0 ? ', ' : ' '}
                <a
                  href={withBase(`/friends/${who.userId}`)}
                  className="font-medium text-foreground underline underline-offset-4 hover:text-primary"
                >
                  {who.name}
                </a>
              </React.Fragment>
            ))}
        </p>
        {invite.groupId && invite.label && (
          <p className="truncate text-sm text-muted-foreground">{invite.label}</p>
        )}
        {invite.groupId && invite.joined.length > 0 && (
          // Group members, named as such: joining through a link makes no friendship (spec F2 §3.2).
          <p className="text-sm text-muted-foreground">
            Joined {invite.groupName ?? 'the group'}:{' '}
            {invite.joined.map((who) => who.name).join(', ')}
          </p>
        )}
        {invite.lockedEmail && (
          <p className="truncate text-sm text-muted-foreground">Only for {invite.lockedEmail}</p>
        )}
      </div>

      {status === 'waiting' &&
        (confirming ? (
          <div className="flex flex-col gap-2 sm:items-end">
            <p className="text-sm text-foreground">
              Turn off this invitation? It stops working right away.
            </p>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="destructive"
                className="min-h-11"
                onClick={() => void confirm()}
                aria-label={`Yes, turn off the ${what}`}
                aria-busy={busy || undefined}
                {...write.blocked}
              >
                Yes, turn off
              </Button>
              <Button type="button" variant="outline" className="min-h-11" onClick={keep}>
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
            onClick={ask}
            aria-label={`Turn off the ${what}`}
            {...write.blocked}
          >
            Turn off
          </Button>
        ))}

      {status === 'expired' && onCreateAnother && !invite.groupId && (
        <Button
          type="button"
          variant="outline"
          className="min-h-11 shrink-0"
          onClick={() => onCreateAnother(invite.label ?? '')}
          aria-label={invite.label ? `Create a new one for ${invite.label}` : 'Create a new one'}
        >
          Create a new one
        </Button>
      )}
    </li>
  );
}
