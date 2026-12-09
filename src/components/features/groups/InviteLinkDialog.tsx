import * as React from 'react';
import { OfflineWriteNotice } from '@/components/features/OfflineWriteNotice';
import { buttonVariants } from '@/components/ui/button';
import { LazyDialog } from '@/components/ui/lazy-dialog';
import { useSharedWrite } from '@/lib/use-can-write';
import { cn } from '@/lib/utils';
import type { InviteLinkDialogProps } from './InviteLinkDialogImpl';

export type { InviteLinkDialogProps };

// The dialog (Base UI dialog stack, the create hook, share and copy) loads on first use: the group page
// shows a plain "Invite with a link" button until it is hovered, focused, touched or clicked.
// `src/tests/lazy-boundaries.test.ts` pins that this file never imports the dialog stack statically.
const load = () => import('./InviteLinkDialogImpl');
const InviteLinkDialogImpl = React.lazy(() =>
  load().then((m) => ({ default: m.InviteLinkDialogImpl })),
);

/**
 * "Invite with a link" for a group's admins (F2c): a light shell over `InviteLinkDialogImpl`, which keeps
 * the whole Dialog composition (trigger + content) in one component. A blocked stand-in (offline, ADR 0015)
 * never loads the dialog; on a page that owns the connection state there is one sentence for every control,
 * and standing alone this shows its own.
 */
export function InviteLinkDialog(props: InviteLinkDialogProps) {
  const { write, owned } = useSharedWrite(props.write);
  return (
    <>
      <LazyDialog
        impl={InviteLinkDialogImpl}
        load={load}
        implProps={{ ...props, write }}
        triggerProps={{ className: cn(buttonVariants({ variant: 'outline' })), ...write.blocked }}
      >
        Invite with a link
      </LazyDialog>
      {owned && <OfflineWriteNotice write={write} />}
    </>
  );
}
