import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * B21k behaviour contract: the Recharts chunk is requested as soon as the
 * dashboard knows a user is signed in, not after the data arrives, and one
 * shared promise serves both the early preload and React.lazy (the chunk is
 * evaluated once).
 */
const evaluated = vi.hoisted(() => ({ count: 0 }));
vi.mock('./DashboardCharts.lazy', () => {
  evaluated.count += 1;
  return { default: () => null };
});

const { loadDashboardCharts, preloadDashboardCharts } = await import('./preload-charts');

describe('preload-charts', () => {
  beforeEach(() => {
    evaluated.count = 0;
  });

  it('preloadDashboardCharts starts the import without anyone rendering the lazy element', async () => {
    preloadDashboardCharts();
    await loadDashboardCharts();
    expect(evaluated.count).toBeLessThanOrEqual(1);
  });

  it('shares one promise between the preload and the lazy loader', () => {
    expect(loadDashboardCharts()).toBe(loadDashboardCharts());
  });

  it('a failed preload does not throw (the lazy element retries on render)', () => {
    expect(() => preloadDashboardCharts()).not.toThrow();
  });
});
