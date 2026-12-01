import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * CLAUDE.md quality bar: "New UI components must appear in the /showcase
 * page." UserMenuIsland (plan B6) is the first Track B island to ship —
 * this asserts it gets a live section, not just a name in the placeholder
 * list the scaffold left behind.
 */
const ROOT = resolve(__dirname, '..', '..');
const src = readFileSync(resolve(ROOT, 'src/pages/showcase.astro'), 'utf8');

describe('/showcase (plan B6)', () => {
  it('mounts UserMenuIsland live', () => {
    expect(src).toMatch(/import\s+UserMenuIsland\s+from\s+['"][^'"]*UserMenuIsland['"]/);
    expect(src).toMatch(/<UserMenuIsland\s+client:idle/);
  });
});

/**
 * Plan B16: "islands never re-invent or stub them" — CurrencySelector,
 * CurrencyExchangeTicker, Editable and ProgressBar are shared widgets every
 * Phase 2 island depends on, so every one of them must get a live showcase
 * section (CLAUDE.md quality bar), not just exist as a file.
 */
describe('/showcase (plan B16)', () => {
  it('mounts CurrencySelector live, hydrated (needs value/onChange state)', () => {
    expect(src).toMatch(
      /import\s+ShowcaseCurrencySelector\s+from\s+['"][^'"]*ShowcaseCurrencySelector['"]/,
    );
    expect(src).toMatch(/<ShowcaseCurrencySelector\s+client:(idle|visible)/);
  });

  it('mounts CurrencyExchangeTicker live, hydrated only when scrolled into view', () => {
    expect(src).toMatch(
      /import\s+CurrencyExchangeTicker\s+from\s+['"][^'"]*CurrencyExchangeTicker['"]/,
    );
    expect(src).toMatch(/<CurrencyExchangeTicker\s+client:visible/);
  });

  it('mounts Editable live, hydrated (needs onValueCommit state)', () => {
    expect(src).toMatch(/import\s+ShowcaseEditable\s+from\s+['"][^'"]*ShowcaseEditable['"]/);
    expect(src).toMatch(/<ShowcaseEditable\s+client:(idle|visible)/);
  });

  it('mounts ProgressBar (no interactivity — rendered statically, no client:* hydration)', () => {
    expect(src).toMatch(/import\s+\{\s*ProgressBar\s*\}\s+from\s+['"][^'"]*progress-bar['"]/);
    expect(src).toMatch(/<ProgressBar\s+value=/);
    expect(src).not.toMatch(/<ProgressBar[^>]*client:/);
  });
});

/**
 * Plan B17a: "CSV export (shared button, before Phase 2)" — CLAUDE.md
 * quality bar requires every reusable widget in `/showcase`, same as B16.
 */
describe('/showcase (plan B17a)', () => {
  it('mounts ExportCsvButton live, hydrated (needs onExport click handling)', () => {
    expect(src).toMatch(
      /import\s+ShowcaseExportCsvButton\s+from\s+['"][^'"]*ShowcaseExportCsvButton['"]/,
    );
    expect(src).toMatch(/<ShowcaseExportCsvButton\s+client:(idle|visible)/);
  });
});

/**
 * Plan B8a: MonthlyTrendsChart/ExpenseDistribution/BalanceOverview are the
 * dashboard's chart widgets — CLAUDE.md quality bar requires them in
 * `/showcase` like every other reusable widget (B16/B17a). The island must
 * load them through `React.lazy` (source-text check here; the built-HTML
 * assertion lives in `scripts/check-charts-bundle.mjs`, chained into
 * `npm run check` after `astro build` — unit tests run before the build and
 * can't grep `dist/`), so Recharts never lands in this page's static import
 * graph.
 */
describe('/showcase (plan B8a)', () => {
  it('mounts ShowcaseDashboardCharts live, hydrated only when scrolled into view', () => {
    expect(src).toMatch(
      /import\s+ShowcaseDashboardCharts\s+from\s+['"][^'"]*ShowcaseDashboardCharts['"]/,
    );
    expect(src).toMatch(/<ShowcaseDashboardCharts\s+client:visible/);
  });

  it('loads the chart widgets through React.lazy, not a static import', () => {
    const islandSrc = readFileSync(
      resolve(ROOT, 'src/components/islands/ShowcaseDashboardCharts.tsx'),
      'utf8',
    );
    expect(islandSrc).toMatch(
      /React\.lazy\(\s*\(\)\s*=>\s*import\(['"][^'"]*DashboardCharts\.lazy['"]\)/,
    );
    expect(islandSrc).not.toMatch(/^import\s+DashboardCharts\s+from/m);
  });
});

/**
 * Plan B11a: EventTimeline is a new reusable widget (expense/event timeline
 * with hover-card detail) — CLAUDE.md quality bar requires it in `/showcase`
 * like every other reusable widget (B8a/B16/B17a). Wrapped in its own
 * ErrorBoundary-mounted island (`mounted-island-error-boundary.test.ts`
 * enforces this generically for every `.astro` mount site), fictional
 * in-memory sample data, `client:visible` (no urgency — below the fold).
 */
describe('/showcase (plan B11a)', () => {
  it('mounts ShowcaseEventTimeline live, hydrated only when scrolled into view', () => {
    expect(src).toMatch(
      /import\s+ShowcaseEventTimeline\s+from\s+['"][^'"]*ShowcaseEventTimeline['"]/,
    );
    expect(src).toMatch(/<ShowcaseEventTimeline\s+client:visible/);
  });
});

/**
 * Plan A7: Tabs is a shared primitive (settlements uses it) with no demo. It is
 * a compound component (Tabs + TabsList + TabsTrigger + TabsContent share
 * state), so CLAUDE.md's rule applies: the whole composition lives in ONE
 * island file and is hydrated as one island, never one `client:*` per part.
 */
describe('/showcase (plan A7)', () => {
  it('mounts ShowcaseTabs live, as one island (compound component), hydrated only when scrolled into view', () => {
    expect(src).toMatch(/import\s+ShowcaseTabs\s+from\s+['"][^'"]*ShowcaseTabs['"]/);
    expect(src).toMatch(/<ShowcaseTabs\s+client:visible/);
    expect(src).not.toMatch(/<(Tabs|TabsList|TabsTrigger|TabsContent)\b[^>]*client:/);
  });
});

/**
 * F5b: the By item editor is a reusable widget, so it gets a live showcase section (CLAUDE.md quality bar). It
 * loads through `React.lazy` inside the island, as it does in the expense form.
 */
describe('/showcase (F5b)', () => {
  it('mounts ItemizedSplitEditor live, hydrated only when scrolled into view, and lazy', () => {
    expect(src).toMatch(
      /import\s+ShowcaseItemizedSplitEditor\s+from\s+['"][^'"]*ShowcaseItemizedSplitEditor['"]/,
    );
    expect(src).toMatch(/<ShowcaseItemizedSplitEditor\s+client:visible/);
    const island = readFileSync(
      resolve(ROOT, 'src/components/islands/ShowcaseItemizedSplitEditor.tsx'),
      'utf8',
    );
    expect(island).toMatch(
      /import\(\s*['"]@\/components\/features\/expenses\/ItemizedSplitEditor['"]\s*\)/,
    );
  });
});

/**
 * F1b: ShareSummaryDialog is a new reusable widget (lazy dialog, B19b). Fixture data only; the demo
 * never touches the network and hydrates when scrolled into view.
 */
describe('/showcase (F1b)', () => {
  it('mounts ShowcaseShareSummary live, hydrated only when scrolled into view', () => {
    expect(src).toMatch(
      /import\s+ShowcaseShareSummary\s+from\s+['"][^'"]*ShowcaseShareSummary['"]/,
    );
    expect(src).toMatch(/<ShowcaseShareSummary\s+client:visible/);
  });
});
