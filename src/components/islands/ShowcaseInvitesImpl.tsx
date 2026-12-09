import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GroupLinksList } from '@/components/features/groups/GroupLinks';
import { InviteLinkDialog } from '@/components/features/groups/InviteLinkDialog';
import { InviteCard } from '@/components/features/invites/InviteCard';
import { InviteCodeInput } from '@/components/features/invites/InviteCodeInput';
import { InviteRow } from '@/components/features/invites/InviteRow';
import type { AppInvite } from '@/schemas/invite';
import type { WriteState } from '@/lib/use-can-write';

// Obviously fictional fixtures (CLAUDE.md quality bar): sample people, a sample code, no real data.
const CODE = 'K7QM-2XRA-9FJD-TW4P';
const NOW = new Date('2026-12-10T12:00:00Z');
const ONLINE: WriteState = {
  canWrite: true,
  noticeId: 'showcase-invite-offline',
  blocked: undefined,
};
const row = (over: Partial<AppInvite>): AppInvite => ({
  id: 'sample',
  label: 'Mom',
  lockedEmail: null,
  expiresAt: '2026-12-22T12:00:00Z',
  maxUses: 1,
  uses: 0,
  revokedAt: null,
  groupId: null,
  groupName: null,
  createdBy: null,
  joined: [],
  createdAt: '2026-12-08T12:00:00Z',
  ...over,
});

/**
 * The three reusable invitation widgets over fixtures, one hydration boundary
 * (the code field holds state). `InviteCard` in its valid and used-up forms, `InviteCodeInput` live, and
 * `InviteRow` in each status, then the group page's admin pieces: the "Invite links" list and the
 * "Invite with a link" trigger (F2c).
 */
export default function ShowcaseInvitesImpl() {
  const [code, setCode] = React.useState('');
  // The dialog's create hook needs a query client; the sample never signs in, so Create link says it failed.
  const [client] = React.useState(() => new QueryClient());
  return (
    <div className="flex flex-col gap-8">
      <div className="grid gap-4 md:grid-cols-2">
        <InviteCard
          label="Invitation (valid)"
          headingLevel={3}
          now={NOW}
          code={CODE}
          preview={{
            status: 'ok',
            inviterName: 'Ana',
            locked: true,
            maskedEmail: 'r***@example.com',
            expiresAt: '2026-12-22T12:00:00Z',
            kind: 'app',
            groupName: null,
            memberCount: null,
          }}
        />
        <InviteCard
          label="Invitation (group link)"
          headingLevel={3}
          now={NOW}
          code={CODE}
          preview={{
            status: 'ok',
            inviterName: 'Ana',
            locked: false,
            maskedEmail: null,
            expiresAt: '2026-12-22T12:00:00Z',
            kind: 'group',
            groupName: 'Sample trip',
            memberCount: 4,
          }}
        />
        <InviteCard
          label="Invitation (already used)"
          headingLevel={3}
          now={NOW}
          code={CODE}
          preview={{
            status: 'used_up',
            inviterName: 'Ana',
            locked: false,
            maskedEmail: null,
            expiresAt: '2026-12-22T12:00:00Z',
            kind: 'app',
            groupName: null,
            memberCount: null,
          }}
        />
      </div>
      <div className="max-w-sm">
        <InviteCodeInput id="showcase-invite-code" value={code} onChange={setCode} />
      </div>
      <ul aria-label="Sample invitations" className="flex flex-col gap-3">
        <InviteRow invite={row({ id: 'a' })} now={NOW} write={ONLINE} onRevoke={() => {}} />
        <InviteRow
          invite={row({
            id: 'j',
            label: 'Rosa',
            uses: 1,
            joined: [{ userId: 'sample-friend', name: 'Rosa Sample' }],
          })}
          now={NOW}
          write={ONLINE}
          onRevoke={() => {}}
        />
        <InviteRow
          invite={row({ id: 'b', label: 'Carlos', uses: 1 })}
          now={NOW}
          write={ONLINE}
          onRevoke={() => {}}
        />
        <InviteRow
          invite={row({ id: 'c', label: 'Auntie', expiresAt: '2026-12-01T12:00:00Z' })}
          now={NOW}
          write={ONLINE}
          onRevoke={() => {}}
          onCreateAnother={() => {}}
        />
        <InviteRow
          invite={row({ id: 'd', label: 'Beto', revokedAt: '2026-12-09T12:00:00Z' })}
          now={NOW}
          write={ONLINE}
          onRevoke={() => {}}
        />
      </ul>
      <div className="flex flex-col gap-3">
        <h3 className="text-sm font-medium text-muted-foreground">Group invite links (admins)</h3>
        <div className="flex flex-col items-start gap-2">
          <QueryClientProvider client={client}>
            <InviteLinkDialog groupId="sample-group" groupName="Sample trip" write={ONLINE} />
          </QueryClientProvider>
          <p className="text-xs text-muted-foreground">
            Opens the real dialog. Making a link needs a signed-in group admin, so Create link
            fails here.
          </p>
        </div>
        <GroupLinksList
          headingId="showcase-group-links"
          now={NOW}
          links={[
            row({
              id: 'g1',
              label: null,
              maxUses: 10,
              uses: 3,
              groupId: 'sample-group',
              createdBy: 'sample-ana',
              expiresAt: '2026-12-16T12:00:00Z',
              createdAt: '2026-12-09T12:00:00Z',
            }),
            row({
              id: 'g2',
              label: 'Flatmates',
              maxUses: 50,
              uses: 0,
              groupId: 'sample-group',
              createdBy: 'sample-beto',
              expiresAt: '2027-01-08T12:00:00Z',
              createdAt: '2026-12-09T12:00:00Z',
            }),
          ]}
          isError={false}
          uid="sample-ana"
          names={{ 'sample-ana': 'Ana', 'sample-beto': 'Beto' }}
          write={ONLINE}
          onRevoke={async () => {}}
        />
        <GroupLinksList
          headingId="showcase-group-links-empty"
          now={NOW}
          links={[]}
          isError={false}
          uid="sample-ana"
          names={{}}
          write={ONLINE}
          onRevoke={async () => {}}
        />
      </div>
    </div>
  );
}
