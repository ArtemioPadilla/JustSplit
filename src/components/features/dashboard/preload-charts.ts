/**
 * One shared import of the Recharts chunk (B21k). `React.lazy` alone starts the
 * download only when the Suspense subtree first renders, which is after the
 * data arrives; the dashboard calls `preloadDashboardCharts()` as soon as a
 * user is known so the chunk downloads in parallel with the data. Both paths
 * use the same promise, so the chunk is requested and evaluated once.
 */
let pending: Promise<typeof import('./DashboardCharts.lazy')> | null = null;

export function loadDashboardCharts() {
  pending ??= import('./DashboardCharts.lazy');
  return pending;
}

export function preloadDashboardCharts(): void {
  // A failed preload must not become an unhandled rejection; drop the cached
  // promise so the lazy element's own render retries the import.
  loadDashboardCharts().catch(() => {
    pending = null;
  });
}
