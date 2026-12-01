import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * `/insights` shell (F9b), same shape as `settlements-page.test.ts`: a static skeleton in the island's
 * `slot="fallback"`, `<InsightsIsland client:only="react">`, and the page is part of every build gate that lists
 * pages. Recharts must stay behind a lazy boundary (`check:charts-bundle` asserts the built graph).
 */
const ROOT = resolve(__dirname, '..', '..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const src = read('src/pages/insights.astro');

describe('/insights shell (F9b)', () => {
  it('mounts InsightsIsland client-only, once, with app navigation', () => {
    expect(src).toMatch(/<InsightsIsland\s+client:only="react"/);
    expect(src.match(/client:/g)).toHaveLength(1);
    expect(src).toMatch(/<BaseLayout[^>]*\bappNav\b/);
  });

  it('has a static skeleton fallback and a no-JS message', () => {
    expect(src).toMatch(/slot="fallback"/);
    expect(src).toMatch(/<noscript>/);
  });

  it('wraps the island in a <main> landmark (axe landmark-one-main/region)', () => {
    expect(src).toMatch(/<main[^>]*>[\s\S]*<InsightsIsland/);
  });

  it('links the base-aware landing page in the no-JS message', () => {
    expect(src).toMatch(/withBase\('\/landing\/'\)/);
  });
});

describe('/insights is covered by the build gates', () => {
  it('is part of the axe smoke run', () => {
    expect(read('scripts/axe-smoke.mjs')).toMatch(/'\/insights'/);
  });

  it('is checked for the signed-in navigation by check:dist', () => {
    const dist = read('scripts/check-dist.mjs');
    expect(dist).toMatch(/'\/insights'/);
    expect(dist).toMatch(/dist\/insights\/index\.html/);
  });

  it('is checked for Recharts staying out of its static graph', () => {
    expect(read('scripts/check-charts-bundle.mjs')).toMatch(/insights/);
  });

  it('has its own page-size budget in the app group, set lower than the group ceiling', () => {
    const budgets = JSON.parse(read('performance-budgets.json')) as {
      groups: { app: { maxStaticJsGzKb: number; overrides: Record<string, number> } };
    };
    const kb = budgets.groups.app.overrides['/insights'];
    expect(kb).toBeGreaterThan(0);
    expect(kb).toBeLessThanOrEqual(budgets.groups.app.maxStaticJsGzKb);
  });
});

describe('the insights island keeps Recharts lazy', () => {
  const island = read('src/components/islands/InsightsIsland.tsx');

  it('reaches the chart wrapper only through a dynamic import()', () => {
    expect(island).toMatch(
      /import\(\s*['"]@\/components\/features\/insights\/InsightsBarChart\.lazy['"]\s*\)/,
    );
    expect(island).not.toMatch(/^import[^;]*from\s+['"]recharts['"]/m);
    expect(island).not.toMatch(/^import[^;]*from\s+['"]@\/components\/ui\/charts['"]/m);
  });

  it('does not read Supabase directly and does not write', () => {
    expect(island).not.toMatch(/@supabase\/supabase-js/);
    expect(island).not.toMatch(/lib\/data\/repos|useUpdate|useCreate|useDelete|useSettleUp/);
  });
});
