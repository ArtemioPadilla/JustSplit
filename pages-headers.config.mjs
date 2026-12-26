/**
 * Astro integration that writes Cloudflare Pages' `_headers` into the build
 * output once the HTML is final (plan B20a, ADR 0016). It runs on every
 * `astro build`, including the private builds of `check:offline` (`ASTRO_OUT_DIR`)
 * and `test:live` (`--outDir`), because it writes into the directory Astro
 * reports, so every browser smoke runs under the CSP production serves.
 *
 * The Supabase origin comes from PUBLIC_SUPABASE_URL: the real environment
 * first, then the `.env*` files Vite would read for the client bundle (`loadEnv`
 * with the PUBLIC_ prefix), so the CSP always allows exactly the project the
 * bundle was built to talk to.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import {
  buildHeadersFile,
  collectInlineScriptHashes,
  cyberEcoHubOrigin,
} from './scripts/lib/pages-headers.mjs';

export function pagesHeaders({ env } = {}) {
  return {
    name: 'justsplit:pages-headers',
    hooks: {
      'astro:build:done': ({ dir }) => {
        const out = fileURLToPath(dir);
        const vars = env ?? loadEnv('production', process.cwd(), 'PUBLIC_');
        const supabaseUrl = vars.PUBLIC_SUPABASE_URL;
        const cyberEcoHub = cyberEcoHubOrigin(
          vars.PUBLIC_CYBERECO_CONNECT,
          vars.PUBLIC_CYBERECO_HUB_URL,
        );
        const text = buildHeadersFile({
          hashes: collectInlineScriptHashes(out),
          supabaseUrl,
          cyberEcoHub,
        });
        writeFileSync(`${out.replace(/\/$/, '')}/_headers`, text);
      },
    },
  };
}
