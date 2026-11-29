/**
 * The PWA configuration (`@vite-pwa/astro`), as plain functions of the deploy
 * base so `astro.config.mjs` and `src/tests/pwa-config.test.ts` share one source.
 * Plan B19. `base` is `BASE` from astro.config.mjs (`/` in production, on
 * Cloudflare Pages and locally; a subpath only for a fork on GitHub project pages); `withBase()` / `import.meta.env.BASE_URL`
 * cannot be evaluated in a config file, hence the helper below.
 */

/** `assetUrl('/JustSplit', '404.html')` -> `/JustSplit/404.html`; exactly one slash, any base shape. */
export const assetUrl = (base, path) => `${base.replace(/\/$/, '')}/${path.replace(/^\//, '')}`;

/**
 * Clean-URL aliases for the precached pages.
 *
 * Astro emits `settlements/index.html`; Workbox already answers `/settlements/`
 * from it (directoryIndex), but the navigation links carry no trailing slash
 * (`/settlements`, `trailingSlash: 'ignore'`), and offline that URL would miss
 * the precache and land on the 404 shell, which cannot render a static page.
 * Cloudflare Pages (like GitHub Pages) redirects `/x` to `/x/` online; the worker has to do it offline.
 * So every `x/index.html` also gets an `x` entry, and `index.html` one for the
 * scope root (with and without the trailing slash).
 *
 * `404.html` is deliberately left as it is. `@vite-pwa/astro`'s own
 * `directoryAndTrailingSlashHandler` renames it to `404`, and then
 * `navigateFallback: '/404.html'` is not a precached URL: `createHandlerBoundToURL`
 * throws while the worker starts, so no worker ever installs.
 */
export function directoryAliasTransform(base) {
  const scope = assetUrl(base, '');
  return async (entries) => {
    const aliases = [];
    for (const entry of entries) {
      if (!entry.url.endsWith('.html')) continue;
      const url = entry.url.replace(/^\//, '');
      if (url === '404.html') continue;
      if (url === 'index.html') {
        aliases.push({ ...entry, url: scope });
        if (scope !== '/') aliases.push({ ...entry, url: scope.replace(/\/$/, '') });
        continue;
      }
      aliases.push({ ...entry, url: url.replace(/\/?index\.html$/, '') });
    }
    return { manifest: [...entries, ...aliases], warnings: [] };
  };
}

/**
 * Supabase's own endpoints, which can share a host with the app under a custom
 * domain and must never be answered with the app shell. (They are cross-origin on
 * `*.supabase.co`, where a navigation cannot reach the fallback anyway: belt and
 * braces.) Plus file-like paths: `/llms.txt` or a sitemap opened offline should
 * fail like a missing file, not render the shell.
 */
export const NAVIGATE_FALLBACK_DENYLIST = [
  /\/auth\/v1\//,
  /\/storage\/v1\//,
  /\/rest\/v1\//,
  /\/realtime\/v1\//,
  /\.(?:txt|xml|json|webmanifest|ico|png|jpe?g|svg|webp|js|css|map|woff2?)$/,
];

export function pwaOptions(base) {
  const dir = assetUrl(base, '');
  const shortcutIcon = {
    src: assetUrl(base, 'icons/pwa-192.png'),
    sizes: '192x192',
    type: 'image/png',
  };
  return {
    // `prompt`, not `autoUpdate`: autoUpdate reloads the page the moment a new
    // worker takes over, which would drop a half-filled expense form. The update
    // waits, `UpdateToast` offers "Reload", and the user picks the moment.
    registerType: 'prompt',
    strategies: 'generateSW',
    // No `includeAssets`: `globPatterns` below already precaches every icon, favicon and
    // apple-touch file by extension, and @vite-pwa/astro 2 reports (and ships) a duplicate
    // entry for each name listed twice. The manifest's own icons are globbed too, so the
    // plugin's `includeManifestIcons` (which adds them again, as `/icons/...` URLs that
    // ignore the worker's scope) is off. app-icons.test.ts keeps the icons covered.
    includeManifestIcons: false,
    includeManifestShortcutIcons: false,
    manifest: {
      id: dir,
      name: 'JustSplit',
      short_name: 'JustSplit',
      // Same sentence as SITE.description (src/lib/site-meta.ts); a .mjs config
      // cannot import it, and src/tests/content-seo-pwa.test.ts pins the length only.
      description:
        'Fair expense splitting, made simple: track, divide and settle shared expenses for couples, friends, households, trips and projects.',
      orientation: 'portrait-primary',
      lang: 'en',
      categories: ['finance', 'productivity'],
      // JustSplit navy (plan B6): --color-primary-600 in global.css, and the
      // layout's <meta name="theme-color">. The splash background is the light
      // theme's --color-background; a manifest has no dark variant.
      theme_color: '#124d8c',
      background_color: '#ffffff',
      display: 'standalone',
      // The directory URL under the base, a precached page: `/JustSplit` (no
      // slash) is a redirect on GitHub Pages and not an offline start.
      start_url: dir,
      scope: dir,
      // Renders of the vector JustSplit logo (plan B20b): `npm run icons`
      // (scripts/render-icons.mjs) writes the PNGs from icons/logo-source.svg
      // ("any") and icons/logo-maskable.svg (full bleed, mark inside the safe
      // zone). The SVG entry lets browsers that take a vector icon use it at any size.
      icons: [
        {
          src: assetUrl(base, 'icons/pwa-192.png'),
          sizes: '192x192',
          type: 'image/png',
          purpose: 'any',
        },
        {
          src: assetUrl(base, 'icons/pwa-512.png'),
          sizes: '512x512',
          type: 'image/png',
          purpose: 'any',
        },
        {
          src: assetUrl(base, 'icons/pwa-maskable-512.png'),
          sizes: '512x512',
          type: 'image/png',
          purpose: 'maskable',
        },
        {
          src: assetUrl(base, 'icons/logo-source.svg'),
          sizes: 'any',
          type: 'image/svg+xml',
          purpose: 'any',
        },
      ],
      // Shortcut icons: the 192 px app icon (launchers pick the nearest size).
      shortcuts: [
        {
          name: 'Add expense',
          short_name: 'Add expense',
          url: assetUrl(base, 'expenses/new/'),
          icons: [shortcutIcon],
        },
        {
          name: 'Settle up',
          short_name: 'Settle up',
          url: assetUrl(base, 'settlements/'),
          icons: [shortcutIcon],
        },
      ],
    },
    generateSW: {
      globPatterns: ['**/*.{js,css,html,svg,png,ico,webp,woff2}'],
      // The maskable SVG is only the source `npm run icons` renders the maskable and
      // apple-touch PNGs from; nothing references it at runtime, so it is not precached.
      // images/ held the pre-migration logo files (one PNG was 1.2 MB) until B20b
      // moved them to design/brand/; the ignore keeps a re-added legacy directory
      // out of every install (app-icons.test.ts also forbids it in public/).
      // showcase/ is the developer component gallery: no user needs it offline, and its
      // page was downloaded (twice, with the alias) by every install (B21k).
      //
      // Fonts (B21m): the UI is English, so only the `latin` and `latin-ext` woff2 subsets of the
      // self-hosted @fontsource-variable families are precached. The other subsets (vietnamese,
      // cyrillic[-ext], greek[-ext]) stay online-only: the browser fetches one through unicode-range
      // when such a character appears, and until then the fallback face renders it.
      globIgnores: [
        'icons/logo-maskable.svg',
        'images/**',
        'showcase/**',
        '_astro/*-{vietnamese,cyrillic,cyrillic-ext,greek,greek-ext}-*.woff2',
      ],
      directoryIndex: 'index.html',
      manifestTransforms: [directoryAliasTransform(base)],
      // The offline shell (spec D2): an offline navigation to an app route with no
      // page of its own (/expenses/abc) gets the 404 shell, which mounts the
      // matching route island. Must be an exact precached URL (see the transform).
      navigateFallback: assetUrl(base, '404.html'),
      navigateFallbackDenylist: NAVIGATE_FALLBACK_DENYLIST,
      // Every query string, not just Workbox's default utm_*/fbclid: otherwise
      // `/auth/callback/?code=…` (Google sign-in on the second visit),
      // `/settlements/?event=…`, `/expenses/new?group=…`, `?next=` and the data
      // table's URL state all miss the precache and are answered with the shell.
      // A `navigateFallbackAllowlist` limited to the dynamic route families would
      // not fix that (a static page with a query string would still miss), so this
      // is the one used; hashed assets carry no query, so nothing else is affected.
      ignoreURLParametersMatching: [/.*/],
      // First install controls the page at once (offline works without a reload);
      // an update waits for the user (`prompt`).
      clientsClaim: true,
      skipWaiting: false,
      // Data is never cached by the worker: RLS-protected rows and signed URLs
      // belong to the query cache (and its logout wipe), not to Cache Storage.
      runtimeCaching: [{ urlPattern: /^https:\/\/[^/]+\.supabase\.co\//, handler: 'NetworkOnly' }],
    },
  };
}
