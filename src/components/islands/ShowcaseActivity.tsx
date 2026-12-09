import * as React from 'react';
import ErrorBoundary from './ErrorBoundary';

// The entry loads on first view, not with the page: /showcase is held to a page-size budget that counts every
// island's static imports (performance-budgets.json), and a gallery sample is not worth a share of it.
const ShowcaseActivityImpl = React.lazy(() => import('./ShowcaseActivityImpl'));

/**
 * /showcase-only wrapper (F6a): `ActivityEntry` over fictional fixtures. Hydrated `client:visible`, and lazy
 * inside.
 */
export default function ShowcaseActivity() {
  return (
    <ErrorBoundary name="ShowcaseActivity">
      <React.Suspense
        fallback={<div className="h-48 animate-pulse rounded bg-muted" aria-busy="true" />}
      >
        <ShowcaseActivityImpl />
      </React.Suspense>
    </ErrorBoundary>
  );
}
