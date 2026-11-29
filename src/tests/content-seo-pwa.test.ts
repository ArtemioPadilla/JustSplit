import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SITE, SITE_ORIGIN } from '../lib/site-meta';
import { GET as llms } from '../pages/llms.txt';
import { GET as llmsFull } from '../pages/llms-full.txt';
import { routeTitle } from '../lib/document-title';

/**
 * B21j behaviour contracts (content, SEO and PWA):
 *  1. The product is closed source: nothing on the site claims otherwise.
 *  2. /privacy and /terms exist, are linked from the footer and the sign-up page,
 *     and are the only legal pages the sitemap adds.
 *  3. Help documents only account features that exist.
 *  4. Every page unfurls (Open Graph + Twitter card) and the sitemap lists only
 *     indexable marketing pages; app and gallery pages are noindex.
 *  5. Titles use one separator and the dynamic app routes set document.title.
 *  6. The browser chrome follows the colour scheme; the manifest is rich enough.
 *  7. llms.txt describes the product in user terms, with absolute URLs.
 */
const ROOT = resolve(__dirname, '..', '..');
// Plain .mjs configs are loaded by a computed path (no type declarations needed).
const { sitemapFilter } = (await import(resolve(ROOT, 'site.config.mjs'))) as {
  sitemapFilter: (page: string) => boolean;
};
const { pwaOptions } = (await import(resolve(ROOT, 'pwa-options.config.mjs'))) as {
  pwaOptions: (base: string) => {
    manifest: { description: string; orientation: string; shortcuts: { icons?: unknown[] }[] };
  };
};
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe('closed source', () => {
  it('site-meta carries no open-source claim and a proprietary licence', () => {
    expect(SITE.description).not.toMatch(/open.source/i);
    expect(SITE.license).toBe('proprietary');
  });
  it('ships a LICENSE that grants nothing', () => {
    expect(read('LICENSE')).toMatch(/Copyright \(c\) 2026 Artemio Padilla\. All rights reserved\./);
  });
  it('README, llms files and marketing pages never say open source / self-host', async () => {
    const texts = [
      read('README.md'),
      await (await llms({} as never)).text(),
      await (await llmsFull({} as never)).text(),
      read('src/pages/landing.astro'),
      read('src/pages/help.astro'),
      read('src/pages/about.astro'),
    ];
    for (const t of texts) expect(t).not.toMatch(/open.source|self-host/i);
  });
});

describe('legal pages', () => {
  it('privacy and terms are marketing pages naming the real processors', () => {
    const privacy = read('src/pages/privacy.astro');
    expect(privacy).toMatch(/<BaseLayout\b[^>]*\bmarketing\b/);
    for (const p of ['Supabase', 'Cloudflare', 'open.er-api.com']) expect(privacy).toContain(p);
    // B21m: the typefaces are self-hosted, so Google Fonts is no longer a processor to disclose.
    expect(privacy).not.toContain('Google Fonts');
    expect(read('src/pages/terms.astro')).toMatch(/<BaseLayout\b[^>]*\bmarketing\b/);
  });
  it('the footer and the sign-up page link both', () => {
    for (const f of ['src/components/common/SiteFooter.astro', 'src/pages/auth/signup.astro']) {
      expect(read(f)).toMatch(/withBase\(['"]\/privacy\/?['"]\)/);
      expect(read(f)).toMatch(/withBase\(['"]\/terms\/?['"]\)/);
    }
  });
  it('ships a security.txt', () => {
    expect(existsSync(resolve(ROOT, 'public/.well-known/security.txt'))).toBe(true);
  });
  it('the feedback dialog warns that reports are public', () => {
    expect(read('src/components/common/FeedbackFAB.astro')).toMatch(/Reports are public on GitHub/);
  });
});

describe('help tells the truth', () => {
  const help = read('src/pages/help.astro') + read('src/lib/help-content.ts');
  it('names no Delete Account control, no email change and no billing', () => {
    expect(help).not.toMatch(/Delete Account/);
    expect(help).not.toMatch(/password or email/);
    expect(help).not.toMatch(/Billing/);
  });
  it('every UI label a help answer names exists in the app source', () => {
    expect(read('src/components/features/profile/AccountSettings.tsx')).toContain(
      'Change password',
    );
    expect(help).toMatch(/Change password/);
  });
});

describe('Open Graph, titles, sitemap', () => {
  const layout = read('src/layouts/BaseLayout.astro');
  it('BaseLayout emits og:* and a large twitter card with an absolute image', () => {
    for (const k of [
      'og:title',
      'og:description',
      'og:url',
      'og:type',
      'og:site_name',
      'og:image',
      'twitter:card',
    ]) {
      expect(layout).toContain(k);
    }
    expect(layout).toContain('summary_large_image');
    expect(existsSync(resolve(ROOT, 'public/og-image.png'))).toBe(true);
  });
  it('og-image.png is 1200x630', () => {
    const png = readFileSync(resolve(ROOT, 'public/og-image.png'));
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(png.readUInt32BE(20)).toBe(630);
  });
  it('the sitemap keeps only indexable marketing pages', () => {
    const keep = ['/landing/', '/about/', '/help/', '/privacy/', '/terms/'];
    for (const p of keep) expect(sitemapFilter(`${SITE_ORIGIN}${p}`)).toBe(true);
    for (const p of [
      '/',
      '/auth/signin/',
      '/auth/signup/',
      '/auth/callback/',
      '/profile/',
      '/showcase/',
      '/expenses/list/',
      '/404/',
      '/events/',
    ]) {
      expect(sitemapFilter(`${SITE_ORIGIN}${p}`), p).toBe(false);
    }
  });
  it('app pages and the showcase are noindex', () => {
    expect(layout).toMatch(/noindex\w*\s*\|\|\s*appNav/);
    expect(read('src/pages/showcase.astro')).toMatch(/<BaseLayout[^>]*\bnoindex\b/);
  });
  it('JSON-LD is emitted on indexable pages only, with offers and no licence claim', () => {
    expect(layout).toMatch(/offers/);
    expect(layout).not.toMatch(/license/i);
    expect(layout).toMatch(/!indexable|indexable\s*\?|indexable\s*&&/);
    expect(read('src/pages/help.astro')).toMatch(/faqJsonLd\(/);
    expect(read('src/pages/landing.astro')).toMatch(/faqJsonLd\(/);
  });
  it('every page title uses the " · " separator, never an em dash', () => {
    const pages = walk(resolve(ROOT, 'src/pages')).filter((f) => f.endsWith('.astro'));
    for (const f of pages) {
      const title =
        /<BaseLayout[\s\S]*?title=(\{`[^`]*`\}|"[^"]*")/.exec(readFileSync(f, 'utf8'))?.[1] ?? '';
      expect(title, f).not.toContain('—');
      expect(title, f).not.toBe('"JustSplit"');
    }
  });
  it('the 404 shell title is not the bare brand', () => {
    expect(read('src/pages/404.astro')).not.toMatch(/title="JustSplit"/);
  });
});

describe('dynamic route titles', () => {
  it('gives every route its own title ending in the brand', () => {
    const names = [
      'expense-detail',
      'expense-edit',
      'event-detail',
      'event-edit',
      'group-detail',
      'friend-detail',
      'not-found',
    ] as const;
    const titles = names.map((n) => routeTitle(n));
    expect(new Set(titles).size).toBe(names.length);
    for (const t of titles) expect(t).toMatch(/ · JustSplit$/);
    expect(routeTitle('not-found')).toBe('Page not found · JustSplit');
  });
  it('AppRouterIsland applies it', () => {
    expect(read('src/components/islands/AppRouterIsland.tsx')).toMatch(/routeTitle\(/);
    expect(read('src/components/islands/AppRouterIsland.tsx')).toMatch(/document\.title/);
  });
});

describe('theme-color and manifest', () => {
  it('has a light and a dark theme-color meta', () => {
    const layout = read('src/layouts/BaseLayout.astro');
    expect(layout).toMatch(/theme-color[^>]*prefers-color-scheme: light/);
    expect(layout).toMatch(/theme-color[^>]*prefers-color-scheme: dark/);
  });
  it('keeps the meta in step with the theme toggle', () => {
    expect(read('src/stores/theme.ts')).toMatch(/theme-color/);
  });
  it('the manifest reuses the site description, gives shortcuts icons and an orientation', () => {
    const m = pwaOptions('/').manifest;
    expect(m.description.length).toBeGreaterThan(40);
    expect(m.orientation).toBe('portrait-primary');
    for (const s of m.shortcuts) expect(s.icons?.length).toBeGreaterThan(0);
  });
});

describe('llms.txt', () => {
  it('describes pages in user terms with absolute URLs and no plan jargon', async () => {
    const body = await (await llms({} as never)).text();
    expect(body).not.toMatch(/plan B\d|Track B|placeholder/i);
    expect(body).toContain(`${SITE_ORIGIN}/landing`);
    expect(body).toContain(`${SITE_ORIGIN}/privacy`);
    expect(body).toContain(`${SITE_ORIGIN}/llms-full.txt`);
  });
  it('llms-full.txt carries the product FAQ, not migration links', async () => {
    const body = await (await llmsFull({} as never)).text();
    expect(body).toMatch(/How do I add an expense\?/);
    expect(body).toMatch(/Is JustSplit free to use\?/);
    expect(body).not.toMatch(/migration/i);
  });
});

describe('landing copy', () => {
  const landing = read('src/pages/landing.astro');
  it('has a value-proposition h1 and uses "whom"', () => {
    expect(landing).toMatch(/<h1[^>]*>[^<]*Split expenses fairly/);
    for (const f of ['src/pages/landing.astro', 'src/pages/about.astro'])
      expect(read(f)).not.toMatch(/who owes who\b(?! ?m)/i);
  });
  it('the demo is self-consistent: payers named, balances add up', () => {
    expect(landing).not.toMatch(/\$178\.33|\$54\.16/);
    expect(landing).toMatch(/\$540/);
    expect(landing).toMatch(/\$180 each/);
  });
});
