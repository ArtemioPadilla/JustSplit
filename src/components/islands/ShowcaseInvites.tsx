import * as React from 'react';
import ErrorBoundary from './ErrorBoundary';

// The widgets load on first view, not with the page: /showcase is held to a page-size budget that counts every
// island's static imports, and the three invitation widgets are not worth a share of it before anyone scrolls here.
const ShowcaseInvitesImpl = React.lazy(() => import('./ShowcaseInvitesImpl'));

/**
 * /showcase-only wrapper (F10b): `InviteCard`, `InviteCodeInput` and `InviteRow` over fictional fixtures, in one
 * hydration boundary (the code field holds state). Hydrated `client:visible`, and lazy inside.
 */
export default function ShowcaseInvites() {
  return (
    <ErrorBoundary name="ShowcaseInvites">
      <React.Suspense
        fallback={<div className="h-64 animate-pulse rounded bg-muted" aria-busy="true" />}
      >
        <ShowcaseInvitesImpl />
      </React.Suspense>
    </ErrorBoundary>
  );
}
