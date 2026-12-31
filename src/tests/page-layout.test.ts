import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Plan B21g behaviour contract: every list route island puts its content in the shared PageContainer (so
 * it has the same gutters as the other routes and does not jump when the static fallback is replaced),
 * the page shell is a flex column that pins the footer to the bottom of the viewport (no footer jump while
 * the route island loads), and the app nav shows when more links wait off-screen.
 */
const ROOT = resolve(__dirname, '..', '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

describe('list islands use the shared PageContainer', () => {
  for (const name of [
    'GroupsListIsland',
    'FriendsIsland',
    'ExpenseListIsland',
    'EventsListIsland',
  ]) {
    it(`${name} wraps its content in <PageContainer>`, () => {
      const src = read(`src/components/islands/${name}.tsx`);
      expect(src).toMatch(/import PageContainer|import \{ PageContainer \}/);
      const body = src.slice(src.indexOf('export default function'));
      expect(body.slice(0, 600)).toContain('<PageContainer');
    });
  }
});

describe('footer does not jump while the route island loads', () => {
  it('body is a min-h-dvh flex column and the footer is pinned with mt-auto', () => {
    const layout = read('src/layouts/BaseLayout.astro');
    const body = /<body class="([^"]*)"/.exec(layout)?.[1].split(/\s+/) ?? [];
    expect(body).toEqual(expect.arrayContaining(['flex', 'flex-col', 'min-h-dvh']));
    expect(read('src/components/common/SiteFooter.astro')).toMatch(
      /<footer class="[^"]*\bmt-auto\b/,
    );
  });

  it('the AuthGate loading skeleton is as tall as the page fallbacks', () => {
    expect(read('src/components/islands/AuthGate.tsx')).toMatch(
      /<Skeleton className="h-64 w-full"/,
    );
  });
});

describe('mobile app nav affordance', () => {
  it('fades the trailing edge while more links are off-screen', () => {
    const header = read('src/components/common/SiteHeader.astro');
    expect(header).toContain('data-fade-end');
    expect(header).toMatch(/mask-image/);
  });
});
