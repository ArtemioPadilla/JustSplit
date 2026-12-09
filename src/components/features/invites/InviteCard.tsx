import * as React from 'react';
import { shortInviteCode } from '@/domain/inviteCode';
import { formatInviteDay } from '@/domain/invites';
import type { InvitePreview } from '@/schemas/invite';
import { cn } from '@/lib/utils';

/** What the server calls an invitation issued by the owner (no inviter profile). */
const ANONYMOUS_INVITER = 'A JustSplit member';

export interface InviteCardProps {
  preview: InvitePreview;
  /** The code the person arrived with; only a masked form is ever printed. */
  code: string;
  /** The page decides which level is its h1; the sign-up page uses 1. */
  headingLevel?: 1 | 2 | 3;
  className?: string;
  /** The current time, for tests and the showcase; defaults to now. */
  now?: Date;
  /** The region's name. One per page is "Invitation"; a gallery with several cards gives each its own (axe landmark-unique). */
  label?: string;
}

function Heading({
  level,
  className,
  children,
}: {
  level: 1 | 2 | 3;
  className?: string;
  children: React.ReactNode;
}) {
  const Tag = `h${level}` as 'h1' | 'h2' | 'h3';
  return <Tag className={className}>{children}</Tag>;
}

/** Whoever to ask for a new invitation: the inviter by name, or "whoever sent it" for an owner invitation. */
function whoToAsk(preview: Exclude<InvitePreview, { status: 'invalid' }>, they = false): string {
  if (preview.inviterName === ANONYMOUS_INVITER) return 'whoever sent it';
  return they ? 'them' : preview.inviterName;
}

/** The one plain sentence for an invitation that cannot be used (spec F10 §3.1). Never says more than the server did. */
export function inviteProblemSentence(preview: InvitePreview): string {
  switch (preview.status) {
    case 'ok':
      // Not a problem; kept so the switch is exhaustive and a caller never gets `undefined`.
      return 'This invitation is ready to use.';
    case 'invalid':
      return "This invitation isn't valid. Check the link or code, or ask whoever sent it for a new one.";
    case 'expired':
      return `This invitation has expired. Ask ${whoToAsk(preview)} for a new one.`;
    case 'used_up':
      return `This invitation has already been used. Ask ${whoToAsk(preview)} for a new one.`;
    case 'revoked':
      return preview.inviterName === ANONYMOUS_INVITER
        ? 'This invitation was turned off. Ask whoever sent it for a new one.'
        : `${preview.inviterName} turned this invitation off. Ask ${whoToAsk(preview, true)} for a new one.`;
  }
}

/**
 * The invitation, as the sign-up page shows it (F10b, spec F10 §3.1, §3.5): who invited you, what
 * joining does, and the code as accepted context (masked, with a check), never a field to fill. A region
 * labelled "Invitation". Validity is text, not colour. An invitation that does not work is one plain
 * sentence, and "isn't valid" covers unknown and wrong codes alike.
 */
export function InviteCard({
  preview,
  code,
  headingLevel = 2,
  className,
  now,
  label = 'Invitation',
}: InviteCardProps) {
  const shell = cn('rounded-xl border bg-card p-5 shadow-sm', className);

  if (preview.status !== 'ok') {
    return (
      <section aria-label={label} className={cn(shell, 'border-border')}>
        <p className="text-sm text-foreground">{inviteProblemSentence(preview)}</p>
      </section>
    );
  }

  const named = preview.inviterName !== ANONYMOUS_INVITER;
  // F2: a group link is for one group. It makes no friendship, so it must not promise one (spec F2 §3.2, §7).
  const groupName = preview.kind === 'group' ? (preview.groupName ?? 'a group') : null;
  const today = now ?? new Date();
  return (
    <section
      aria-label={label}
      className={cn(shell, 'border-primary/30 bg-gradient-to-b from-primary/10 to-card')}
    >
      <div className="flex items-start gap-4">
        <span
          aria-hidden="true"
          className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary font-display text-xl font-semibold text-primary-foreground"
        >
          {named ? preview.inviterName.trim().charAt(0).toUpperCase() || '+' : '+'}
        </span>
        <div className="min-w-0 space-y-1">
          <Heading
            level={headingLevel}
            className="font-display text-xl font-semibold leading-tight tracking-tight text-foreground"
          >
            {groupName !== null
              ? named
                ? `${preview.inviterName} invited you to join ${groupName}`
                : `You're invited to join ${groupName}`
              : named
                ? `${preview.inviterName} invited you to JustSplit`
                : "You're invited to JustSplit"}
          </Heading>
          {groupName !== null ? (
            <>
              {preview.memberCount !== null && (
                <p className="text-sm text-muted-foreground">
                  {preview.memberCount === 1 ? '1 member' : `${preview.memberCount} members`}
                </p>
              )}
              <p className="text-sm text-foreground">
                Members will see your name. You&apos;ll see the expenses the group shares with you.
              </p>
            </>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">Split costs with friends and family.</p>
              {named && (
                <p className="text-sm text-foreground">
                  You&apos;ll be connected with {preview.inviterName} when you join.
                </p>
              )}
            </>
          )}
        </div>
      </div>

      {preview.locked && preview.maskedEmail && (
        <p className="mt-4 rounded-md bg-muted px-3 py-2 text-sm text-foreground">
          This invitation is only for {preview.maskedEmail}. Use that address to join.
        </p>
      )}

      <p className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-border/60 pt-3 text-xs text-muted-foreground">
        <span>
          Invitation{' '}
          <span className="font-mono tracking-wider text-foreground">{shortInviteCode(code)}</span>
        </span>
        <span aria-hidden="true">✓</span>
        <span className="sr-only">accepted</span>
        <span>valid until {formatInviteDay(preview.expiresAt, today)}</span>
      </p>
    </section>
  );
}
