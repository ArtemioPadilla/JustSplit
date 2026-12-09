/**
 * JoinIsland: `/join/`, where a group invite link lands (F2b, spec F2 §3.2, §5, §6, §12; ADR 0023).
 * Mounted `client:only="react"` from `src/pages/join.astro`, WITHOUT the AuthGate redirect: a signed-out
 * visitor is the main reader of this page, and must see the group before being asked for anything.
 *
 * What can be on the page (one `<h1>` in each):
 *  - no code: "Open your invite link again to join a group" (or, right after sign-up, the group the
 *    sign-up already put the person in: the database joined them when the account was claimed);
 *  - a group link that works: the group card, then "Create account to join" / "I have an account" (signed
 *    out, both come back here through `?next=/join/`) or "Join <Group>" / "Not now" (signed in);
 *  - an app invitation (not a group): explained, with the way to sign up;
 *  - a link that does not work: the card's one plain sentence and a way forward;
 *  - offline, or unreachable: the preview needs the network, so it says so.
 *
 * The page only previews and asks. Who may join, and whether the group has room, is the database's
 * (`join_group_with_invite`); a UI-only gate would be decoration.
 */
import * as React from 'react';
import { useStore } from '@nanostores/react';

import { OfflineWriteNotice } from '@/components/features/OfflineWriteNotice';
import { InviteCard } from '@/components/features/invites/InviteCard';
import { Button } from '@/components/ui/button';
import { PageContainer } from '@/components/ui/page-container';
import { Skeleton } from '@/components/ui/skeleton';
import { authAdapter } from '@/lib/data/adapter';
import { joinGroup, preview as previewInvite } from '@/lib/data/repos/invites';
import { withBase } from '@/lib/href';
import { claimInviteOnce, type FirstJoin } from '@/lib/invite-claim';
import { clearStashedInviteCode, takeInviteFromLocation } from '@/lib/invite-session';
import { isOffline, refuseIfOffline, writeErrorMessage } from '@/lib/offline-write';
import { useCanWrite } from '@/lib/use-can-write';
import { $authReady, $user } from '@/stores/session';
import type { GroupJoinStatus, InvitePreview } from '@/schemas/invite';
import AuthIsland from './AuthIsland';
import ErrorBoundary from './ErrorBoundary';

const ANONYMOUS_INVITER = 'A JustSplit member';

type Phase =
  | { kind: 'checking' }
  | { kind: 'no-code' }
  | { kind: 'offline'; code: string }
  | { kind: 'unreachable'; code: string }
  | { kind: 'preview'; code: string; preview: InvitePreview };

export default function JoinIsland() {
  return (
    <PageContainer className="max-w-xl">
      <ErrorBoundary name="JoinIsland">
        <AuthIsland whenUnconfigured="children">
          <JoinContent />
        </AuthIsland>
      </ErrorBoundary>
    </PageContainer>
  );
}

const H1 = 'font-display text-2xl font-semibold leading-tight tracking-tight text-foreground';

function whoToAsk(inviterName: string, they = false): string {
  if (inviterName === ANONYMOUS_INVITER) return 'whoever sent it';
  return they ? 'them' : inviterName;
}

/** The one plain sentence for a refusal from `join_group_with_invite`. Never says more than the server did. */
function joinSentence(status: GroupJoinStatus, inviterName: string): string {
  const anonymous = inviterName === ANONYMOUS_INVITER;
  switch (status) {
    case 'expired':
      return `This link has expired. Ask ${whoToAsk(inviterName)} for a new one.`;
    case 'revoked':
      return anonymous
        ? 'This link was turned off. Ask whoever sent it for a new one.'
        : `${inviterName} turned this link off. Ask ${whoToAsk(inviterName, true)} for a new one.`;
    case 'used_up':
      return `This link has been used too many times. Ask ${whoToAsk(inviterName)} for a new one.`;
    case 'group_full':
      return `This group is full (50 members). Ask ${whoToAsk(inviterName)} to make room.`;
    case 'rate_limited':
      return 'Too many attempts. Try again in an hour.';
    case 'invalid':
    case 'joined':
    case 'already_member':
      return `This invitation isn't valid. Check the link, or ask ${whoToAsk(inviterName)} for a new one.`;
  }
}

function JoinContent() {
  const user = useStore($user);
  const authReady = useStore($authReady);
  // A build without Supabase env never resolves a session; the preview fails there and says so.
  const sessionKnown = !authAdapter || authReady;
  const uid = user?.uid;

  const [phase, setPhase] = React.useState<Phase>({ kind: 'checking' });
  const contentRef = React.useRef<HTMLDivElement>(null);
  // After the first result, a change of state (Try again, reconnecting) moves focus to the new heading.
  const interacted = React.useRef(false);

  // `null`: this page view has no code at all.
  const check = React.useCallback(async (code: string | null) => {
    if (code === null) {
      setPhase({ kind: 'no-code' });
      return;
    }
    if (isOffline()) {
      setPhase({ kind: 'offline', code });
      return;
    }
    setPhase({ kind: 'checking' });
    try {
      setPhase({ kind: 'preview', code, preview: await previewInvite(code) });
    } catch {
      // The network, not the code: never say an invitation is invalid because the check could not run.
      setPhase(isOffline() ? { kind: 'offline', code } : { kind: 'unreachable', code });
    }
  }, []);

  React.useEffect(() => {
    const code = takeInviteFromLocation();
    void check(code);

    // A link opened in the tab already on this page only changes the fragment: no reload.
    const onHashChange = () => {
      if (!window.location.hash) return;
      const next = takeInviteFromLocation();
      if (next) void check(next);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [check]);

  // Offline at load: look again as soon as the connection is back, with no reload.
  const offlineCode = phase.kind === 'offline' ? phase.code : null;
  React.useEffect(() => {
    if (!offlineCode) return;
    const onOnline = () => void check(offlineCode);
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [offlineCode, check]);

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

  return (
    <div ref={contentRef} className="space-y-6">
      {phase.kind === 'checking' || !sessionKnown ? (
        <Checking />
      ) : phase.kind === 'no-code' ? (
        <NoCode uid={uid} />
      ) : phase.kind === 'offline' ? (
        <div className="space-y-4">
          <h1 className={H1}>Group invitation</h1>
          <p className="text-sm text-foreground">
            You&apos;re offline. Connect to see this invitation.
          </p>
          <Links signedIn={Boolean(user)} />
        </div>
      ) : phase.kind === 'unreachable' ? (
        <div className="space-y-4">
          <h1 className={H1}>We couldn&apos;t check this invitation</h1>
          <p className="text-sm text-muted-foreground">
            Check your connection and try again. Your invitation is still saved in this tab.
          </p>
          <Button type="button" className="min-h-11" onClick={() => void check(phase.code)}>
            Try again
          </Button>
        </div>
      ) : (
        <Invitation code={phase.code} preview={phase.preview} signedIn={Boolean(user)} />
      )}
    </div>
  );
}

function Checking() {
  return (
    <div className="space-y-4" aria-busy="true">
      <h1 className={H1}>Checking your invitation</h1>
      <Skeleton className="h-28 w-full" />
      <Skeleton className="h-11 w-full" />
    </div>
  );
}

/** Where to go when there is nothing to join: the dashboard when signed in, sign-in or home when not. */
function Links({ signedIn }: { signedIn: boolean }) {
  return (
    <div className="flex flex-wrap gap-2">
      {signedIn ? (
        <Button asChild variant="outline" className="min-h-11">
          <a href={withBase('/')}>Go to your dashboard</a>
        </Button>
      ) : (
        <>
          <Button asChild variant="outline" className="min-h-11">
            <a href={withBase('/auth/signin/')}>Sign in</a>
          </Button>
          <Button asChild variant="outline" className="min-h-11">
            <a href={withBase('/')}>Go to the home page</a>
          </Button>
        </>
      )}
    </div>
  );
}

function NoCode({ uid }: { uid: string | undefined }) {
  // Right after sign-up the database may already have put the person in the group (the code travelled
  // with the account and was claimed at the first session). Say so instead of "open the link again".
  const [joined, setJoined] = React.useState<FirstJoin | null>(null);
  const [looked, setLooked] = React.useState(!uid);
  React.useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    void claimInviteOnce(uid).then((result) => {
      if (cancelled) return;
      setJoined(result?.groupId ? result : null);
      setLooked(true);
    });
    return () => {
      cancelled = true;
    };
  }, [uid]);

  if (!looked) return <Checking />;
  if (joined?.groupId) {
    const name = joined.groupName || 'the group';
    return (
      <div className="space-y-4">
        <h1 className={H1}>You joined {name}</h1>
        <p className="text-sm text-muted-foreground">
          You&apos;ll see the expenses the group shares with you.
        </p>
        <Button asChild className="min-h-11">
          <a href={withBase(`/groups/${encodeURIComponent(joined.groupId)}`)}>Open {name}</a>
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <h1 className={H1}>Open your invite link again to join a group</h1>
      <p className="text-sm text-muted-foreground">
        The link carries the invitation, and this page no longer has it.
      </p>
      <Button asChild variant="outline" className="min-h-11">
        <a href={withBase('/')}>Go to the dashboard</a>
      </Button>
    </div>
  );
}

function Invitation({
  code,
  preview,
  signedIn,
}: {
  code: string;
  preview: InvitePreview;
  signedIn: boolean;
}) {
  if (preview.status !== 'ok') {
    return (
      <div className="space-y-4">
        <h1 className={H1}>This invitation can&apos;t be used</h1>
        <InviteCard preview={preview} code={code} />
        <Links signedIn={signedIn} />
      </div>
    );
  }

  if (preview.kind !== 'group') {
    return (
      <div className="space-y-4">
        <h1 className={H1}>This is an invitation to JustSplit</h1>
        <InviteCard preview={preview} code={code} headingLevel={2} />
        {signedIn ? (
          <>
            <p className="text-sm text-muted-foreground">
              You already have a JustSplit account, so there is nothing to join here. This
              invitation is for someone new.
            </p>
            <Links signedIn />
          </>
        ) : (
          <Button asChild className="min-h-11">
            <a href={withBase('/auth/signup/')}>Create your account</a>
          </Button>
        )}
      </div>
    );
  }

  return signedIn ? (
    <SignedInJoin code={code} preview={preview} />
  ) : (
    <div className="space-y-4">
      <InviteCard preview={preview} code={code} headingLevel={1} />
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button asChild variant="outline" className="min-h-11 sm:flex-1">
          <a href={withBase('/auth/signup/?next=/join/')}>Create account to join</a>
        </Button>
        <Button asChild variant="outline" className="min-h-11 sm:flex-1">
          <a href={withBase('/auth/signin/?next=/join/')}>I have an account</a>
        </Button>
      </div>
    </div>
  );
}

/** Everything but a busy server is final: the link will not work on a second try. */
const RETRYABLE: ReadonlySet<string> = new Set(['rate_limited', 'error']);

function SignedInJoin({
  code,
  preview,
}: {
  code: string;
  preview: Extract<InvitePreview, { status: 'ok' }>;
}) {
  const write = useCanWrite();
  const [pending, setPending] = React.useState(false);
  const [outcome, setOutcome] = React.useState<{ kind: string; sentence: string } | null>(null);
  const notNowRef = React.useRef<HTMLAnchorElement>(null);
  const groupName = preview.groupName ?? 'this group';

  // A final refusal removes the Join button, so focus goes to what is left rather than to the page top.
  React.useEffect(() => {
    if (outcome && !RETRYABLE.has(outcome.kind)) notNowRef.current?.focus();
  }, [outcome]);

  async function join(event: React.MouseEvent) {
    if (refuseIfOffline(event) || pending) return;
    setPending(true);
    setOutcome(null);
    try {
      const result = await joinGroup(code);
      if (result.status === 'joined' || result.status === 'already_member') {
        clearStashedInviteCode();
        // A full navigation: the group page loads its own data; the button stays busy until it does.
        window.location.assign(withBase(`/groups/${encodeURIComponent(result.groupId)}`));
        return;
      }
      setOutcome({
        kind: result.status,
        sentence: joinSentence(result.status, preview.inviterName),
      });
    } catch (error) {
      setOutcome({
        kind: 'error',
        sentence: writeErrorMessage(
          error,
          "We couldn't join the group. Check your connection and try again.",
        ),
      });
    }
    setPending(false);
  }

  const final = outcome !== null && !RETRYABLE.has(outcome.kind);

  return (
    <div className="space-y-4">
      <InviteCard preview={preview} code={code} headingLevel={1} />
      {/* The one live region: always present, so a sentence put in it is announced once. */}
      <p role="status" className={outcome ? 'text-sm text-foreground' : 'sr-only'}>
        {outcome?.sentence ?? ''}
      </p>
      <OfflineWriteNotice write={write} />
      <div className="flex flex-col gap-2 sm:flex-row">
        {!final && (
          <Button
            type="button"
            className="h-auto min-h-11 whitespace-normal sm:flex-1"
            aria-busy={pending || undefined}
            {...write.blocked}
            onClick={(event) => void join(event)}
          >
            Join {groupName}
          </Button>
        )}
        <Button asChild variant="outline" className="min-h-11 sm:flex-1">
          <a ref={notNowRef} href={withBase('/')}>
            Not now
          </a>
        </Button>
      </div>
    </div>
  );
}
