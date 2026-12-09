import * as React from 'react';
import { OfflineWriteNotice } from '@/components/features/OfflineWriteNotice';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { inviteShareText } from '@/domain/inviteCode';
import { formatInviteDay } from '@/domain/invites';
import { useCreateGroupLink } from '@/lib/data/hooks/useCreateGroupLink';
import { InviteQuotaError, type CreatedInvite } from '@/lib/data/repos/invites';
import { refuseIfOffline, writeErrorMessage } from '@/lib/offline-write';
import { useCanWrite, type WriteState } from '@/lib/use-can-write';
import { staticSubscribe, useClientPreference } from '@/lib/use-client-preference';
import { cn } from '@/lib/utils';
import { notifyError, notifySuccess } from '@/stores/notifications';

export interface InviteLinkDialogProps {
  groupId: string;
  groupName: string;
  /** The page's connection state (ADR 0015), for the trigger; the shell always passes one. */
  write?: WriteState;
}

const EXPIRES = [
  ['1', '1 day'],
  ['7', '7 days'],
  ['30', '30 days'],
] as const;
const USES = [
  ['1', 'Once'],
  ['10', '10 times'],
  ['50', '50 times'],
] as const;

const QUOTA_SENTENCE =
  "You've used all your invitations. Turn off a link or invitation that hasn't been used yet, or ask for more.";
const GENERIC_SENTENCE = "We couldn't create the link. Please try again.";

const hasShare = (): boolean => typeof navigator !== 'undefined' && 'share' in navigator;

/**
 * The real "Invite with a link" dialog, loaded on first use by the light shell (`InviteLinkDialog.tsx`);
 * nothing else imports this file. The whole Dialog composition (trigger + content) lives in this one
 * component (CLAUDE.md compound-component rule).
 *
 * The link is made on the device and exists only in this component's state: never in the query cache
 * (persisted), storage or the URL. After "Done" it is gone, and a lost link means turning it off and making
 * another. One announcement per action, through the shared toast region; the only live region of its own is
 * the form's error.
 */
export function InviteLinkDialogImpl({
  groupId,
  groupName,
  write: triggerWrite,
  defaultOpen = false,
}: InviteLinkDialogProps & { defaultOpen?: boolean }) {
  const [open, setOpen] = React.useState(defaultOpen);
  const [expires, setExpires] = React.useState('7');
  const [uses, setUses] = React.useState('10');
  const [error, setError] = React.useState<string | null>(null);
  const [created, setCreated] = React.useState<CreatedInvite | null>(null);
  const [now] = React.useState(() => new Date());
  const createLink = useCreateGroupLink();
  const canShare = useClientPreference(hasShare, false, staticSubscribe);
  // The trigger follows the page's state (one sentence per page); the dialog has its own, because it can be
  // open when the connection drops and its button must say why it is blocked.
  const inDialog = useCanWrite();
  const ownTrigger = useCanWrite();
  const trigger = triggerWrite ?? ownTrigger;
  // The dialog may mount already open (the shell's stand-in asked for it), so name the trigger explicitly
  // for focus to return to it on close.
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const createdRef = React.useRef<HTMLElement>(null);

  // Move focus to what just appeared: the link. The button that was focused is gone.
  React.useEffect(() => {
    if (created) createdRef.current?.focus();
  }, [created]);

  function handleOpenChange(next: boolean) {
    if (next && refuseIfOffline()) return;
    setOpen(next);
    // A closed dialog forgets the link and the error; the choices are kept for the next one.
    if (!next) {
      setCreated(null);
      setError(null);
    }
  }

  async function handleCreate() {
    if (refuseIfOffline()) return;
    setError(null);
    try {
      const result = await createLink.mutateAsync({
        groupId,
        input: {
          expiresInDays: Number(expires) as 1 | 7 | 30,
          maxUses: Number(uses) as 1 | 10 | 50,
        },
      });
      setCreated(result);
      notifySuccess('Link created');
    } catch (failure) {
      setError(
        failure instanceof InviteQuotaError
          ? QUOTA_SENTENCE
          : writeErrorMessage(failure, GENERIC_SENTENCE),
      );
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
      await navigator.share({
        title: `Join ${groupName} on JustSplit`,
        text: inviteShareText(link),
      });
    } catch (failure) {
      // Dismissing the share sheet is a choice, not a failure.
      if (failure instanceof DOMException && failure.name === 'AbortError') return;
      await copy(inviteShareText(link), 'Message copied', 'message');
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger
        ref={triggerRef}
        className={cn(buttonVariants({ variant: 'outline' }))}
        {...trigger.blocked}
      >
        Invite with a link
      </DialogTrigger>
      <DialogContent finalFocus={triggerRef}>
        <DialogHeader>
          <DialogTitle>Invite with a link</DialogTitle>
          <DialogDescription>
            Make a link that lets people join {groupName}. You choose how long it works and how many
            times it can be used.
          </DialogDescription>
        </DialogHeader>

        {created ? (
          <section
            ref={createdRef}
            aria-label="Your group link"
            tabIndex={-1}
            className="flex flex-col gap-3 rounded-lg border border-primary/40 bg-primary/5 p-4 focus-visible:outline-2 focus-visible:outline-ring"
          >
            <Label htmlFor="group-link-field">Invite link</Label>
            <Input
              id="group-link-field"
              readOnly
              value={created.link}
              onFocus={(event) => event.currentTarget.select()}
              className="h-11 font-mono text-sm"
            />
            <p className="text-sm text-foreground">
              Anyone with this link can join {groupName} until{' '}
              {formatInviteDay(created.invite.expiresAt, now)}. You can turn it off any time.
            </p>
            <p className="text-sm text-muted-foreground">
              This link won&apos;t be shown again. If you lose it, turn it off and create another.
            </p>
            <div className="flex flex-wrap gap-2">
              {canShare && (
                <Button
                  type="button"
                  className="min-h-11"
                  onClick={() => void share(created.link)}
                >
                  Share…
                </Button>
              )}
              <Button
                type="button"
                variant={canShare ? 'outline' : 'default'}
                className="min-h-11"
                onClick={() => void copy(created.link, 'Link copied', 'link')}
              >
                Copy link
              </Button>
            </div>
          </section>
        ) : (
          <div className="flex flex-col gap-5">
            <ChoiceGroup
              id="group-link-expires"
              legend="Expires in"
              value={expires}
              onChange={setExpires}
              options={EXPIRES}
            />
            <ChoiceGroup
              id="group-link-uses"
              legend="Can be used"
              value={uses}
              onChange={setUses}
              options={USES}
            />
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
        )}

        <OfflineWriteNotice write={inDialog} />
        <DialogFooter>
          {created ? (
            <DialogClose className={cn(buttonVariants({ variant: 'default' }), 'min-h-11')}>
              Done
            </DialogClose>
          ) : (
            <>
              <DialogClose className={cn(buttonVariants({ variant: 'outline' }), 'min-h-11')}>
                Cancel
              </DialogClose>
              <Button
                type="button"
                className="min-h-11"
                onClick={() => void handleCreate()}
                aria-busy={createLink.isPending || undefined}
                {...inDialog.blocked}
              >
                Create link
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface ChoiceGroupProps {
  id: string;
  legend: string;
  value: string;
  onChange: (next: string) => void;
  options: readonly (readonly [string, string])[];
}

/** One labelled radio group. Each option is a whole row at least 44 px tall, so the target is not the 16 px dot. */
function ChoiceGroup({ id, legend, value, onChange, options }: ChoiceGroupProps) {
  return (
    <div className="flex flex-col gap-1">
      <p id={`${id}-legend`} className="text-sm font-medium text-foreground">
        {legend}
      </p>
      <RadioGroup
        aria-labelledby={`${id}-legend`}
        value={value}
        onValueChange={(next) => onChange(String(next))}
        className="flex flex-col gap-0 sm:flex-row sm:gap-6"
      >
        {options.map(([optionValue, label]) => (
          <div key={optionValue} className="flex min-h-11 items-center gap-2">
            <RadioGroupItem value={optionValue} id={`${id}-${optionValue}`} aria-label={label} />
            <Label htmlFor={`${id}-${optionValue}`} className="flex min-h-11 flex-1 items-center">
              {label}
            </Label>
          </div>
        ))}
      </RadioGroup>
    </div>
  );
}
