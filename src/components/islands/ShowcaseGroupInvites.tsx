import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GroupLinksList } from '@/components/features/groups/GroupLinks';
import { InviteLinkDialog } from '@/components/features/groups/InviteLinkDialog';
import type { AppInvite } from '@/schemas/invite';
import type { WriteState } from '@/lib/use-can-write';

// Obviously fictional fixtures (CLAUDE.md quality bar): sample people and a sample group, no real data.
const NOW = new Date('2026-12-10T12:00:00Z');
const ONLINE: WriteState = {
  canWrite: true,
  noticeId: 'showcase-group-invite-offline',
  blocked: undefined,
};
const row = (over: Partial<AppInvite>): AppInvite => ({
  id: 'sample',
  label: null,
  lockedEmail: null,
  expiresAt: '2026-12-16T12:00:00Z',
  maxUses: 10,
  uses: 0,
  revokedAt: null,
  groupId: 'sample-group',
  groupName: 'Sample trip',
  createdBy: 'sample-ana',
  joined: [],
  createdAt: '2026-12-09T12:00:00Z',
  ...over,
});

/**
 * The group page's admin pieces over fixtures (F2c): the "Invite with a link" trigger and the "Invite links"
 * list. Its own lazy chunk, loaded from `ShowcaseInvitesImpl`, so /showcase's static graph does not grow.
 */
export default function ShowcaseGroupInvites() {
  // The dialog's create hook needs a query client; the sample never signs in, so Create link says it failed.
  const [client] = React.useState(() => new QueryClient());
  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-sm font-medium text-muted-foreground">Group invite links (admins)</h3>
      <div className="flex flex-col items-start gap-2">
        <QueryClientProvider client={client}>
          <InviteLinkDialog groupId="sample-group" groupName="Sample trip" write={ONLINE} />
        </QueryClientProvider>
        <p className="text-xs text-muted-foreground">
          Opens the real dialog. Making a link needs a signed-in group admin, so Create link fails
          here.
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
  );
}
