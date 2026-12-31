import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { fallbackFaces, readMetrics } from '../../scripts/font-fallbacks.mjs';

/**
 * B21m (Inceptor #327): the layout loaded Fraunces, Hanken Grotesk and JetBrains Mono from
 * Google Fonts (every visitor's IP goes to a third party, and a strict CSP
 * must allow two extra hosts), and the stacks had no metric-matched
 * fallbacks, so the swap shifted the layout. The fonts are now served by the
 * site, and scripts/font-fallbacks.mjs computes the fallback faces.
 */
const require = createRequire(import.meta.url);
const read = (rel: string) => readFileSync(rel, 'utf8');
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
const font = (pkg: string, file: string) =>
  readFileSync(join(require.resolve(`${pkg}/package.json`), '..', 'files', file));
const GOOGLE = /fonts\.googleapis\.com|fonts\.gstatic\.com/;
const PACKAGES = [
  '@fontsource-variable/fraunces',
  '@fontsource-variable/hanken-grotesk',
  '@fontsource-variable/jetbrains-mono',
];

describe('self-hosted fonts', () => {
  it('the layout makes no request to Google Fonts and imports the packages', () => {
    const layout = read('src/layouts/BaseLayout.astro');
    expect(layout).not.toMatch(GOOGLE);
    for (const pkg of PACKAGES) expect(layout).toContain(`import '${pkg}`);
  });

  it('the stacks put the webfont first and its metric-matched fallbacks right after', () => {
    const css = read('src/styles/global.css');
    expect(css).toMatch(/--font-sans:\s*'Hanken Grotesk Variable',\s*'Hanken Grotesk Fallback'/);
    expect(css).toMatch(/--font-display:\s*'Fraunces Variable',\s*'Fraunces Fallback'/);
    expect(css).toMatch(/--font-mono:\s*'JetBrains Mono Variable'/);
  });
});

describe('scripts/font-fallbacks.mjs', () => {
  const hanken = font(
    '@fontsource-variable/hanken-grotesk',
    'hanken-grotesk-latin-wght-normal.woff2',
  );
  const fraunces = font('@fontsource-variable/fraunces', 'fraunces-latin-wght-normal.woff2');

  it('reads the metrics of a WOFF2 file', () => {
    const m = readMetrics(hanken);
    expect(m.unitsPerEm).toBe(1000);
    expect(m.ascent).toBe(1000);
    expect(m.descent).toBe(-303);
    // Capsize publishes 450 for the static regular; the variable default is the same design.
    expect(Math.abs(m.xWidthAvg - 450)).toBeLessThanOrEqual(5);
  });

  it('rejects a buffer that is not a font', () => {
    expect(() => readMetrics(Buffer.from('not a font'))).toThrow(/font/i);
  });

  it('the fallback faces in global.css are the script output for the shipped fonts', () => {
    const css = squash(read('src/styles/global.css'));
    expect(css).toContain(
      squash(fallbackFaces(hanken, { family: 'Hanken Grotesk', kind: 'sans' })),
    );
    expect(css).toContain(squash(fallbackFaces(fraunces, { family: 'Fraunces', kind: 'serif' })));
  });

  it('emits one face per local font, each with size-adjust and the three overrides', () => {
    const out = fallbackFaces(hanken, { family: 'Hanken Grotesk', kind: 'sans' });
    for (const local of ['Arial', 'Roboto', 'Liberation Sans']) {
      expect(out).toContain(`local('${local}')`);
    }
    expect(out.match(/size-adjust:/g)).toHaveLength(3);
    expect(out.match(/ascent-override:/g)).toHaveLength(3);
    expect(out.match(/descent-override:/g)).toHaveLength(3);
    expect(out.match(/line-gap-override:/g)).toHaveLength(3);
  });
});

describe('self-hosted fonts: CSP, offline and privacy', () => {
  it('no first-party source or script names a Google Fonts host (the CSP generator and its config included)', () => {
    for (const file of [
      'scripts/lib/pages-headers.mjs',
      'pages-headers.config.mjs',
      'src/layouts/BaseLayout.astro',
      'src/pages/privacy.astro',
    ]) {
      expect(read(file), file).not.toMatch(GOOGLE);
    }
  });

  it('the service worker precaches woff2 files, so the typefaces exist offline', () => {
    expect(read('pwa-options.config.mjs')).toMatch(/globPatterns:\s*\[[^\]]*woff2/);
  });

  it('declares the three packages as dependencies', () => {
    const deps = JSON.parse(read('package.json')).dependencies;
    for (const pkg of PACKAGES) expect(deps[pkg], pkg).toBeTruthy();
  });
});

describe('font files are never inlined as data: URIs', () => {
  // Vite inlines assets under 4 kB as data: URIs, and some fontsource subsets are that small.
  // The enforced CSP says font-src 'self', so a data: font is blocked and its glyphs fall back
  // (caught by the live smoke in CI on PR #73). Fonts are always emitted as files instead.
  it('assetsInlineLimit refuses every font format and leaves other assets to the default', async () => {
    // Imported the way build-chunks.test.ts does: build.config.mjs has no type declarations.
    const MOD = pathToFileURL(resolve(__dirname, '../../build.config.mjs')).href;
    const { assetsInlineLimit } = (await import(/* @vite-ignore */ MOD)) as {
      assetsInlineLimit: (file: string) => false | undefined;
    };
    for (const file of [
      '/x/fraunces-latin-wght-normal.woff2',
      'a.woff',
      'b.ttf',
      'c.otf',
      'd.eot',
    ]) {
      expect(assetsInlineLimit(file), file).toBe(false);
    }
    for (const file of ['icon.svg', 'logo.png', 'chunk.js'])
      expect(assetsInlineLimit(file), file).toBeUndefined();
  });

  it('astro.config.mjs passes it to the Vite build', () => {
    const config = read('astro.config.mjs');
    expect(config).toMatch(/assetsInlineLimit/);
  });
});
