/**
 * SignUpIsland: `/auth/signup/`, the front door of the invite-only beta (F10b, spec F10 §3.1, §3.2, §3.5;
 * ADR 0032). Mounted `client:only="react"` from `src/pages/auth/signup.astro`.
 *
 * Three things can be on the page:
 *  - an invitation that works (from the link's `#invite=CODE`, from the tab's stash after a reload, or typed
 *    below): "Ana invited you to JustSplit", then the account form;
 *  - an invitation that does not work: one plain sentence, then the invite-only state;
 *  - no invitation: JustSplit is invite-only for now, a field for a code, and a way to sign in. No waiting
 *    list: collecting e-mails needs a place to keep them and someone to answer (spec F10 §3.2, §9).
 *
 * The page only previews and carries the code. The gate is the database's Before User Created hook; a UI-only
 * gate would be decoration (spec F10 §1).
 */
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { InviteCard, inviteProblemSentence } from '@/components/features/invites/InviteCard';
import { InviteCodeInput } from '@/components/features/invites/InviteCodeInput';
import { isCompleteInviteCode } from '@/domain/inviteCode';
import { preview as previewInvite } from '@/lib/data/repos/invites';
import {
  clearStashedInviteCode,
  stashInviteCode,
  takeInviteFromLocation,
} from '@/lib/invite-session';
import { withBase } from '@/lib/href';
import type { InvitePreview, OkInvitePreview } from '@/schemas/invite';
import ErrorBoundary from './ErrorBoundary';
import CyberEcoSignIn from '@/components/features/auth/CyberEcoSignIn';
import SignUpForm from './SignUpForm';

type OkPreview = OkInvitePreview;

type Phase =
  | { kind: 'checking' }
  | { kind: 'invite'; code: string; preview: OkPreview }
  | { kind: 'problem'; code: string; preview: InvitePreview }
  | { kind: 'unreachable'; code: string }
  | { kind: 'no-invite' };

const UNREACHABLE = "We couldn't check your invitation. Check your connection and try again.";

export interface SignUpIslandProps {
  /** Where "Sign in" goes. Defaults to the base-aware sign-in page. */
  signInHref?: string;
}

export default function SignUpIsland(props: SignUpIslandProps) {
  return (
    <ErrorBoundary name="SignUpIsland">
      {import.meta.env.PUBLIC_JUSTSPLIT_BACKEND === 'hub' ? (
        <CyberEcoSignIn heading="Create your account" intent="signup" />
      ) : (
        <SignUpIslandInner {...props} />
      )}
    </ErrorBoundary>
  );
}

function SignUpIslandInner({ signInHref = withBase('/auth/signin/') }: SignUpIslandProps) {
  const [phase, setPhase] = React.useState<Phase>({ kind: 'checking' });
  // The one polite announcement, for a result that arrives with no focus change (the page load).
  const [announcement, setAnnouncement] = React.useState('');
  const contentRef = React.useRef<HTMLDivElement>(null);
  // After the first result, every later change of state moves focus to the new heading: the control that
  // was focused (Continue, Create account) is gone, and focus must not fall back to the top of the page.
  const interacted = React.useRef(false);

  const check = React.useCallback(async (code: string, announce: boolean) => {
    setPhase({ kind: 'checking' });
    try {
      const result = await previewInvite(code);
      if (result.status === 'ok') {
        setPhase({ kind: 'invite', code, preview: result });
        if (announce)
          setAnnouncement(
            result.kind === 'group'
              ? `Invitation accepted. ${result.inviterName} invited you to join ${result.groupName ?? 'a group'}.`
              : `Invitation accepted. ${result.inviterName} invited you to JustSplit.`,
          );
      } else {
        setPhase({ kind: 'problem', code, preview: result });
        if (announce) setAnnouncement(`Invitation not accepted. ${inviteProblemSentence(result)}`);
      }
    } catch {
      // The network, not the code: never say an invitation is invalid because the check could not run.
      setPhase({ kind: 'unreachable', code });
    }
  }, []);

  React.useEffect(() => {
    const code = takeInviteFromLocation();
    if (code) void check(code, true);
    else setPhase({ kind: 'no-invite' });

    // An invitation link opened in the tab that is already on this page (pasted into the address bar, or
    // followed from another app) only changes the fragment, so the browser does not reload the page.
    const onHashChange = () => {
      if (!window.location.hash) return;
      const next = takeInviteFromLocation();
      if (next) void check(next, true);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [check]);

  React.useEffect(() => {
    if (phase.kind === 'checking') return;
    if (!interacted.current) {
      interacted.current = true;
      return;
    }
    const heading = contentRef.current?.querySelector('h1');
    if (heading) {
      heading.setAttribute('tabindex', '-1');
      heading.focus();
    }
  }, [phase]);

  function accepted(code: string, result: OkPreview) {
    stashInviteCode(code);
    setPhase({ kind: 'invite', code, preview: result });
  }

  async function reCheck(code: string) {
    // The gate rejected a code the preview had accepted (used up or expired in between, or an address that
    // does not match). Ask again so the card says exactly what is true now.
    try {
      const result = await previewInvite(code);
      if (result.status !== 'ok') setPhase({ kind: 'problem', code, preview: result });
    } catch {
      // Keep the form and its message: the rejection text already told the person what to do.
    }
  }

  return (
    <div ref={contentRef} className="space-y-6">
      <p role="status" className="sr-only">
        {announcement}
      </p>

      {phase.kind === 'checking' && (
        <div className="space-y-4" aria-busy="true">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      )}

      {phase.kind === 'invite' && (
        <>
          <InviteCard
            preview={phase.preview}
            code={phase.code}
            headingLevel={1}
            className="shadow-none"
          />
          <SignUpForm
            heading="Create your account"
            headingLevel={2}
            submitLabel="Create account"
            signInHref={signInHref}
            inviteCode={phase.code}
            lockedMask={phase.preview.locked ? phase.preview.maskedEmail : null}
            onSignedUp={clearStashedInviteCode}
            onInviteRejected={() => void reCheck(phase.code)}
          />
        </>
      )}

      {phase.kind === 'unreachable' && (
        <div className="space-y-4">
          <h1 className="font-display text-xl font-semibold tracking-tight text-foreground">
            We couldn&apos;t check your invitation
          </h1>
          <p role="alert" className="text-sm text-muted-foreground">
            Check your connection and try again. Your invitation is still saved in this tab.
          </p>
          <Button type="button" className="min-h-11" onClick={() => void check(phase.code, false)}>
            Try again
          </Button>
          <SignInLine signInHref={signInHref} />
        </div>
      )}

      {phase.kind === 'problem' && (
        <InviteCard
          preview={phase.preview}
          code={phase.code}
          headingLevel={2}
          className="shadow-none"
        />
      )}

      {(phase.kind === 'problem' || phase.kind === 'no-invite') && (
        <InviteOnly signInHref={signInHref} onAccepted={accepted} />
      )}
    </div>
  );
}

function SignInLine({ signInHref }: { signInHref: string }) {
  return (
    <p className="text-center text-sm text-muted-foreground">
      Already have an account?{' '}
      <a
        href={signInHref}
        className="font-medium text-foreground underline underline-offset-4 hover:text-primary"
      >
        Sign in
      </a>
    </p>
  );
}

/** "JustSplit is invite-only for now": what to do without an invitation, and the field for one you have. */
function InviteOnly({
  signInHref,
  onAccepted,
}: {
  signInHref: string;
  onAccepted: (code: string, preview: OkPreview) => void;
}) {
  const [value, setValue] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const errorId = React.useId();

  async function submit() {
    if (pending) return;
    if (!isCompleteInviteCode(value)) {
      setError('Enter all 16 characters of the code, in four groups of four.');
      inputRef.current?.focus();
      return;
    }
    setError(null);
    setPending(true);
    try {
      const result = await previewInvite(value);
      if (result.status === 'ok') {
        onAccepted(value, result);
        return;
      }
      setError(inviteProblemSentence(result));
    } catch {
      setError(UNREACHABLE);
    } finally {
      setPending(false);
    }
    inputRef.current?.focus();
  }

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h1 className="font-display text-xl font-semibold tracking-tight text-foreground">
          JustSplit is invite-only for now
        </h1>
        <p className="text-sm text-foreground">
          We&apos;re opening it to friends and family first.
        </p>
        <p className="text-sm text-muted-foreground">
          If someone you know uses JustSplit, ask them for an invitation link.
        </p>
      </div>

      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        className="space-y-3 rounded-lg border border-border bg-muted/40 p-4"
      >
        <h2 className="text-sm font-semibold text-foreground">Have a code?</h2>
        <InviteCodeInput
          value={value}
          onChange={(next) => {
            setValue(next);
            setError(null);
          }}
          onSubmit={() => void submit()}
          invalid={Boolean(error)}
          describedBy={error ? errorId : undefined}
          inputRef={inputRef}
        />
        {error && (
          <p id={errorId} className="text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" className="min-h-11 w-full" aria-busy={pending || undefined}>
          Continue
        </Button>
      </form>

      <SignInLine signInHref={signInHref} />
    </div>
  );
}
