/**
 * Single source of truth for the canonical production origin.
 *
 * WHY a plain .mjs module, not site-meta.ts: astro.config.mjs runs in Node
 * before Vite starts and cannot import TypeScript that uses import.meta.env.
 * src/lib/site-meta.ts re-exports the same value; src/tests/site-meta.test.ts
 * asserts both stay in sync.
 *
 * ADR 0016 (supersedes spec D2's GitHub Pages): production is Cloudflare Pages at
 * https://split.cybere.co, served from the root of its own host (base '/').
 * `justsplit.cybere.co` is only a zone redirect to this origin; it never serves
 * a page, so no canonical link, sitemap or JSON-LD may ever name it. Changing the
 * origin: here + src/lib/site-meta.ts + public/robots.txt.
 */
export const SITE_ORIGIN = 'https://split.cybere.co';

/** Canonical URL for the site root (origin + base subpath). */
export function canonicalUrl(base = '/') {
  return `${SITE_ORIGIN}${base === '/' ? '' : base.replace(/\/$/, '')}`;
}

/**
 * Pages the sitemap lists: the indexable marketing pages only (B21j). Auth pages
 * and the 404 shell are noindex, the signed-in app pages redirect a visitor to
 * /landing/, `/` is the dashboard shell and /showcase/ a component gallery;
 * listing any of them contradicts their own robots meta. An allowlist, so a new
 * app page is out of the sitemap until someone decides otherwise.
 */
export const SITEMAP_PATHS = ['/landing/', '/about/', '/help/', '/privacy/', '/terms/'];

/** `@astrojs/sitemap` `filter`: true keeps the page. */
export function sitemapFilter(page) {
  return SITEMAP_PATHS.includes(new URL(page).pathname);
}
