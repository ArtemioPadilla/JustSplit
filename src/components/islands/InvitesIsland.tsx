import * as React from 'react';
import { InvitesPanel } from '@/components/features/invites/InvitesPanel';
import { PageContainer } from '@/components/ui/page-container';
import AuthGate from './AuthGate';
import AuthIsland from './AuthIsland';
import ErrorBoundary from './ErrorBoundary';

/**
 * `/invites`' route island (F10b, spec F10 §3.3): `ErrorBoundary > AuthIsland > AuthGate > Content`, the same
 * composition as the other route islands. The `<h1>` lives outside the gated subtree so axe's
 * `page-has-heading-one` passes in every auth state. Mounted `client:only="react"` from
 * `src/pages/invites.astro`. Everything with data lives in `InvitesPanel`.
 */
export default function InvitesIsland() {
  return (
    <PageContainer>
      <h1 className="mb-2 font-display text-2xl font-semibold tracking-tight text-foreground">
        Invite friends &amp; family
      </h1>
      <ErrorBoundary name="InvitesIsland">
        <AuthIsland>
          <AuthGate>
            <InvitesPanel />
          </AuthGate>
        </AuthIsland>
      </ErrorBoundary>
    </PageContainer>
  );
}
