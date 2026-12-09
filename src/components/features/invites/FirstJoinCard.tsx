import { Button } from '@/components/ui/button';
import { withBase } from '@/lib/href';

export interface FirstJoinCardProps {
  inviterId: string;
  inviterName: string;
  /** F2b: the group a group link put the person in. Replaces the friendship wording. */
  groupId?: string;
  groupName?: string | null;
  onDismiss: () => void;
}

/**
 * The one-time dashboard card for someone who just joined through an invitation (F10b, spec F10 §3.4):
 * "You're connected with Ana. Create a group to start splitting." The friendship already exists (the
 * database made it when the invitation was claimed); the card only says so and offers the two obvious next
 * steps. Dismissible, kept per user on this device, not a live region: it is part of the page when the
 * dashboard loads, not an event, so a screen reader meets it in reading order instead of being interrupted.
 */
export function FirstJoinCard({
  inviterId,
  inviterName,
  groupId,
  groupName,
  onDismiss,
}: FirstJoinCardProps) {
  if (groupId) {
    // A group link makes no friendship (spec F2 §3.2): say which group, and open it.
    const name = groupName || 'the group';
    const joined = `You joined ${name}`;
    return (
      <section
        aria-label={joined}
        className="flex flex-col gap-4 rounded-xl border border-primary/30 bg-gradient-to-br from-primary/10 to-card p-5 shadow-sm sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="min-w-0 space-y-1">
          <h2 className="font-display text-lg font-semibold tracking-tight text-foreground">
            {joined}
          </h2>
          <p className="text-sm text-muted-foreground">
            You&apos;ll see the expenses the group shares with you.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild className="min-h-11">
            <a href={withBase(`/groups/${encodeURIComponent(groupId)}`)}>Open {name}</a>
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="min-h-11"
            onClick={onDismiss}
            aria-label="Dismiss this message"
          >
            Dismiss
          </Button>
        </div>
      </section>
    );
  }
  const heading = `You're connected with ${inviterName}`;
  return (
    <section
      aria-label={heading}
      className="flex flex-col gap-4 rounded-xl border border-primary/30 bg-gradient-to-br from-primary/10 to-card p-5 shadow-sm sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="min-w-0 space-y-1">
        <h2 className="font-display text-lg font-semibold tracking-tight text-foreground">
          {heading}
        </h2>
        <p className="text-sm text-muted-foreground">Create a group to start splitting.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild className="min-h-11">
          <a href={withBase(`/groups/new?with=${encodeURIComponent(inviterId)}`)}>
            Create a group with {inviterName}
          </a>
        </Button>
        <Button asChild variant="outline" className="min-h-11">
          <a href={withBase('/expenses/new')}>Add an expense</a>
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="min-h-11"
          onClick={onDismiss}
          aria-label="Dismiss this message"
        >
          Dismiss
        </Button>
      </div>
    </section>
  );
}
