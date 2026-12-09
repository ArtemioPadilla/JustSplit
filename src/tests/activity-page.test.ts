import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * `/activity` shell (F6a), same shape as `settlements-page.test.ts`: a static skeleton in the island's
 * `slot="fallback"`, `<ActivityIsland client:only="react">`, and the page is part of every build gate that lists
 * pages. A pure read: no chart library, no write.
 */
const ROOT = resolve(__dirname, '..', '..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const src = read('src/pages/activity.astro');

describe('/activity shell (F6a)', () => {
  it('mounts ActivityIsland client-only, once, with app navigation', () => {
    expect(src).toMatch(/<ActivityIsland\s+client:only="react"/);
    expect(src.match(/client:/g)).toHaveLength(1);
    expect(src).toMatch(/<BaseLayout[^>]*\bappNav\b/);
  });

  it('has a static skeleton fallback and a no-JS message', () => {
    expect(src).toMatch(/slot="fallback"/);
    expect(src).toMatch(/<noscript>/);
  });

  it('wraps the island in a <main> landmark (axe landmark-one-main/region)', () => {
    expect(src).toMatch(/<main[^>]*>[\s\S]*<ActivityIsland/);
  });

  it('links the base-aware landing page in the no-JS message', () => {
    expect(src).toMatch(/withBase\('\/landing\/'\)/);
  });
});

describe('/activity is covered by the build gates', () => {
  it('is part of the axe smoke run', () => {
    expect(read('scripts/axe-smoke.mjs')).toMatch(/'\/activity'/);
  });

  it('is checked for the signed-in navigation by check:dist', () => {
    const dist = read('scripts/check-dist.mjs');
    expect(dist).toMatch(/'\/activity'/);
    expect(dist).toMatch(/dist\/activity\/index\.html/);
  });

  it('has its own page-size budget in the app group, set lower than the group ceiling', () => {
    const budgets = JSON.parse(read('performance-budgets.json')) as {
      groups: { app: { maxStaticJsGzKb: number; overrides: Record<string, number> } };
    };
    const kb = budgets.groups.app.overrides['/activity'];
    expect(kb).toBeGreaterThan(0);
    expect(kb).toBeLessThanOrEqual(budgets.groups.app.maxStaticJsGzKb);
  });
});

describe('the activity island is a pure read', () => {
  const island = read('src/components/islands/ActivityIsland.tsx');

  it('does not read Supabase directly and does not write', () => {
    expect(island).not.toMatch(/@supabase\/supabase-js/);
    expect(island).not.toMatch(/lib\/data\/repos|useUpdate|useCreate|useDelete|useSettleUp/);
  });
});

describe('/activity is covered by the live smoke (F6a)', () => {
  const live = read('scripts/live-smoke.mjs');

  it('has an audit page state and a short flow', () => {
    expect(live).toMatch(/name: 'activity', path: '\/activity'/);
    expect(live).toMatch(/goto\(a, '\/activity'\)/);
  });
});

describe('the dashboard card and the showcase', () => {
  it('lazy-loads the dashboard card so the / budget does not move', () => {
    const dash = read('src/components/islands/DashboardIsland.tsx');
    expect(dash).toMatch(
      /React\.lazy\(\s*\(\) => import\(['"]@\/components\/features\/dashboard\/RecentActivity\.lazy['"]\),?\s*\)/,
    );
    expect(dash).not.toMatch(/^import[^;]*RecentActivity/m);
  });

  it('shows ActivityEntry in /showcase', () => {
    expect(read('src/pages/showcase.astro')).toMatch(/ShowcaseActivity/);
    expect(read('src/components/islands/ShowcaseActivityImpl.tsx')).toMatch(/<ActivityEntry\b/);
  });

  it('keeps the /showcase sample out of the page budget (loaded lazily)', () => {
    const wrapper = read('src/components/islands/ShowcaseActivity.tsx');
    expect(wrapper).toMatch(/React\.lazy\(\(\) => import\('\.\/ShowcaseActivityImpl'\)\)/);
    expect(wrapper).not.toMatch(/^import[^;]*ActivityEntry/m);
  });
});
