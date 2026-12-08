import * as React from 'react';
import { Button } from '@/components/ui/button';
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

function statusSentence(status: InviteStatus, invite: AppInvite, now: Date): string {
  switch (status) {
    case 'waiting':
      return `Waiting · expires ${formatInviteDay(invite.expiresAt, now)}`;
    case 'used':
      // The creator cannot see who redeemed an invitation (redemptions are closed to every client, ADR 0032),
      // so this says what is true: someone signed up, and they appear in Friends once confirmed.
      return 'Used · someone signed up. They show up in your Friends once they confirm their email.';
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
  const name = invite.label ?? `Invitation from ${created}`;
  const target = invite.label ? `for ${invite.label}` : `created on ${created}`;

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
        status === 'turned-off' || status === 'expired' ? 'opacity-90' : null,
      )}
    >
      <div className="min-w-0 space-y-0.5">
        <p className="truncate font-medium text-foreground">{name}</p>
        <p className="text-sm text-muted-foreground">{statusSentence(status, invite, now)}</p>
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
                aria-label={`Yes, turn off the invitation ${target}`}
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
            aria-label={`Turn off the invitation ${target}`}
            {...write.blocked}
          >
            Turn off
          </Button>
        ))}

      {status === 'expired' && onCreateAnother && (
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
