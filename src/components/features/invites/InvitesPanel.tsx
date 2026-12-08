import * as React from 'react';
import { useStore } from '@nanostores/react';
import { OfflineWriteNotice } from '@/components/features/OfflineWriteNotice';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/ui/error-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { inviteShareText } from '@/domain/inviteCode';
import { INVITE_DEFAULT_QUOTA, formatInviteDay, invitesLeft } from '@/domain/invites';
import { useCreateInvite } from '@/lib/data/hooks/useCreateInvite';
import { useInvites } from '@/lib/data/hooks/useInvites';
import { useRevokeInvite } from '@/lib/data/hooks/useRevokeInvite';
import { InviteQuotaError, type CreatedInvite } from '@/lib/data/repos/invites';
import { refuseIfOffline, writeErrorMessage } from '@/lib/offline-write';
import { useCanWrite } from '@/lib/use-can-write';
import { staticSubscribe, useClientPreference } from '@/lib/use-client-preference';
import { $user } from '@/stores/session';
import { notifyError, notifySuccess } from '@/stores/notifications';
import { InviteRow } from './InviteRow';

const hasShare = (): boolean => typeof navigator !== 'undefined' && 'share' in navigator;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const QUOTA_SENTENCE =
  "You've used all your invitations. Turn off one that hasn't been used yet, or ask for more.";
const GENERIC_SENTENCE = "We couldn't create the invitation. Please try again.";

/**
 * `/invites`' content (F10b, spec F10 §3.3, §5; ADR 0032, ADR 0015): how many invitations are left, the form
 * to make one, the link shown ONCE after it is made, and the list of what happened to each.
 *
 * One connection state for the page (`useCanWrite`, one visible sentence): Create and Turn off are writes and
 * are blocked and explained offline, what was typed stays, and the list renders from the cache. Every action
 * is announced once, through the shared toast region; this component owns no live region of its own except the
 * form's error, which is the only place an error is shown.
 */
export function InvitesPanel() {
  const user = useStore($user);
  const uid = user?.uid;
  const write = useCanWrite();
  const invitesQuery = useInvites(uid);
  const createInvite = useCreateInvite();
  const revokeInvite = useRevokeInvite();
  const canShare = useClientPreference(hasShare, false, staticSubscribe);

  const [now] = React.useState(() => new Date());
  const [label, setLabel] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [emailError, setEmailError] = React.useState<string | null>(null);
  const [formError, setFormError] = React.useState<string | null>(null);
  // The link exists only in this component's state: never in the query cache (persisted), storage or the URL.
  const [created, setCreated] = React.useState<CreatedInvite | null>(null);

  const labelRef = React.useRef<HTMLInputElement>(null);
  const createdRef = React.useRef<HTMLElement>(null);
  const focusLabel = React.useRef(false);

  // Move focus to what just appeared: the link region after creating, the label field after "Create a new one".
  React.useEffect(() => {
    if (created) createdRef.current?.focus();
  }, [created]);
  React.useEffect(() => {
    if (!created && focusLabel.current) {
      focusLabel.current = false;
      labelRef.current?.focus();
    }
  }, [created, label]);

  const invites = invitesQuery.data;
  const left = invites ? invitesLeft(invites, now) : null;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (refuseIfOffline(event)) return;
    setFormError(null);
    setEmailError(null);
    const lockedEmail = email.trim();
    if (lockedEmail && !EMAIL_SHAPE.test(lockedEmail)) {
      setEmailError('Enter a full email address, like name@example.com.');
      return;
    }
    try {
      const result = await createInvite.mutateAsync({
        label: label.trim() || undefined,
        lockedEmail: lockedEmail || undefined,
      });
      setLabel('');
      setEmail('');
      setCreated(result);
      notifySuccess('Invitation created');
    } catch (error) {
      setFormError(
        error instanceof InviteQuotaError
          ? QUOTA_SENTENCE
          : writeErrorMessage(error, GENERIC_SENTENCE),
      );
    }
  }

  async function handleRevoke(id: string) {
    try {
      await revokeInvite.mutateAsync(id);
      notifySuccess('Invitation turned off');
    } catch (error) {
      notifyError(writeErrorMessage(error, "Couldn't turn this invitation off. Please try again."));
    }
  }

  async function copy(text: string, done: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      notifyError(`Couldn't copy the ${what}`, {
        description: 'Select the text and copy it by hand.',
      });
      return;
    }
    notifySuccess(done);
  }

  async function share(link: string) {
    try {
      await navigator.share({ title: 'JustSplit invitation', text: inviteShareText(link) });
    } catch (error) {
      // Dismissing the share sheet is a choice, not a failure.
      if (error instanceof DOMException && error.name === 'AbortError') return;
      await copy(inviteShareText(link), 'Message copied', 'message');
    }
  }

  function startAnother(previousLabel: string) {
    focusLabel.current = true;
    setCreated(null);
    setLabel(previousLabel);
  }

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-1">
        {left !== null && (
          <p className="text-sm font-medium text-foreground">
            {left} of {INVITE_DEFAULT_QUOTA} invitations left
          </p>
        )}
        <p className="text-sm text-muted-foreground">
          Each invitation is a personal link. It works once and expires in 14 days. Whoever joins
          with it knows, before signing up, that they&apos;ll be connected with you.
        </p>
      </div>

      <OfflineWriteNotice write={write} />

      {created ? (
        <CreatedLink
          created={created}
          now={now}
          regionRef={createdRef}
          canShare={canShare}
          onShare={() => void share(created.link)}
          onCopyLink={() => void copy(created.link, 'Link copied', 'link')}
          onCopyCode={() => void copy(created.code, 'Code copied', 'code')}
          onDone={() => setCreated(null)}
        />
      ) : (
        <form
          onSubmit={(event) => void handleSubmit(event)}
          noValidate
          className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5 shadow-sm"
        >
          <h2 className="text-lg font-semibold text-foreground">New invitation</h2>
          <div className="flex flex-col gap-2">
            <Label htmlFor="invite-label">
              Who is it for? <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Input
              ref={labelRef}
              id="invite-label"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              maxLength={60}
              autoComplete="off"
              placeholder="Mom"
              aria-describedby="invite-label-hint"
              className="h-11"
            />
            <p id="invite-label-hint" className="text-xs text-muted-foreground">
              Only you see this. It helps you tell your invitations apart.
            </p>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="invite-email">
              Only for this email{' '}
              <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Input
              id="invite-email"
              type="email"
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                setEmailError(null);
              }}
              autoComplete="off"
              placeholder="name@example.com"
              aria-invalid={emailError ? true : undefined}
              aria-describedby={emailError ? 'invite-email-error' : 'invite-email-hint'}
              className="h-11"
            />
            {emailError ? (
              <p id="invite-email-error" className="text-sm text-destructive">
                {emailError}
              </p>
            ) : (
              <p id="invite-email-hint" className="text-xs text-muted-foreground">
                If you add one, the link stops working for anyone who signs up with another address.
              </p>
            )}
          </div>
          {formError && (
            <p role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          )}
          <Button
            type="submit"
            className="min-h-11 sm:self-start"
            aria-busy={createInvite.isPending || undefined}
            {...write.blocked}
          >
            Create invitation
          </Button>
        </form>
      )}

      <section aria-labelledby="your-invitations-heading" className="flex flex-col gap-3">
        <h2 id="your-invitations-heading" className="text-lg font-semibold text-foreground">
          Your invitations
        </h2>
        {invitesQuery.isError && invites === undefined ? (
          <ErrorState
            title="Something went wrong loading your invitations"
            hint="Please try again in a moment."
            action={
              <Button
                type="button"
                onClick={() => void invitesQuery.refetch()}
                disabled={invitesQuery.isFetching}
              >
                Retry
              </Button>
            }
          />
        ) : invites === undefined ? (
          <div className="flex flex-col gap-3" aria-busy="true">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : invites.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
            You haven&apos;t invited anyone yet. Anyone who joins with your link is connected as
            friends with you.
          </p>
        ) : (
          <ul aria-label="Your invitations" className="flex flex-col gap-3">
            {invites.map((invite) => (
              <InviteRow
                key={invite.id}
                invite={invite}
                now={now}
                write={write}
                onRevoke={handleRevoke}
                onCreateAnother={startAnother}
                busy={revokeInvite.isPending && revokeInvite.variables === invite.id}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

interface CreatedLinkProps {
  created: CreatedInvite;
  now: Date;
  regionRef: React.RefObject<HTMLElement | null>;
  canShare: boolean;
  onShare: () => void;
  onCopyLink: () => void;
  onCopyCode: () => void;
  onDone: () => void;
}

/** The link, shown once, in a labelled region. Copying it is not a write, so it works offline. */
function CreatedLink({
  created,
  now,
  regionRef,
  canShare,
  onShare,
  onCopyLink,
  onCopyCode,
  onDone,
}: CreatedLinkProps) {
  return (
    <section
      ref={regionRef}
      aria-label="Your invitation link"
      tabIndex={-1}
      className="flex flex-col gap-4 rounded-xl border border-primary/40 bg-gradient-to-b from-primary/10 to-card p-5 shadow-sm focus-visible:outline-2 focus-visible:outline-ring"
    >
      <h2 className="text-lg font-semibold text-foreground">
        {created.invite.label
          ? `Your invitation for ${created.invite.label} is ready`
          : 'Your invitation is ready'}
      </h2>
      <p className="break-all rounded-md border border-border bg-background px-3 py-2 font-mono text-sm text-foreground select-all">
        {created.link}
      </p>
      <p className="text-sm text-foreground">
        Anyone with this link can join until {formatInviteDay(created.invite.expiresAt, now)}. It
        works once.
      </p>
      <p className="text-sm text-muted-foreground">
        This link won&apos;t be shown again. If you lose it, turn the invitation off and create
        another.
      </p>
      <div className="flex flex-wrap gap-2">
        {canShare && (
          <Button type="button" className="min-h-11" onClick={onShare}>
            Share…
          </Button>
        )}
        <Button
          type="button"
          variant={canShare ? 'outline' : 'default'}
          className="min-h-11"
          onClick={onCopyLink}
        >
          Copy link
        </Button>
        <Button type="button" variant="outline" className="min-h-11" onClick={onCopyCode}>
          Copy code
        </Button>
        <Button type="button" variant="ghost" className="min-h-11" onClick={onDone}>
          Done
        </Button>
      </div>
    </section>
  );
}
