import { execFileSync, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Plan B20: the cutover preflight (`scripts/cutover/preflight.mjs`, runbook
 * `docs/runbooks/cutover.md`). It checks every precondition it can verify
 * read-only and prints a pass/fail table. These tests pin: the evaluators, that
 * every request is a GET, that no secret or key value is ever printed, and the
 * two worlds that matter (everything ready; and the state found on 2026-11-29:
 * no DNS, the preview deploy skipped for missing Cloudflare secrets, `main`
 * unprotected, PRs open against `main`).
 */
const SCRIPT = resolve(__dirname, '../../scripts/cutover/preflight.mjs');
const HEADERS_LIB = resolve(__dirname, '../../scripts/lib/pages-headers.mjs');

type Row = {
  id: string;
  status: 'PASS' | 'FAIL' | 'WARN' | 'SKIP';
  gate: string;
  detail: string;
  step: string;
};
type Mod = {
  DEFAULTS: Record<string, string>;
  REQUIRED_CHECKS: readonly string[];
  parseArgs: (argv: string[]) => {
    phase: string;
    launch: boolean;
    json: boolean;
    repo: string;
    help: boolean;
  };
  evaluateSecrets: (names: string[]) => Row[];
  evaluateVariables: (vars: { name: string; value: string }[]) => Row[];
  evaluateProtection: (p: unknown, phase: string) => Row[];
  evaluateSecurityHeaders: (h: unknown, o: { label: string; supabaseUrl?: string }) => Row[];
  evaluatePublicAuthSettings: (s: unknown) => Row[];
  evaluateAuthConfig: (c: Record<string, unknown>) => Row[];
  isCloudflareIp: (ip: string) => boolean;
  canonicalHref: (html: string) => string | null;
  parseCsp: (csp: string) => Map<string, string[]>;
  runPreflight: (o: { phase: string; repo: string }, deps: unknown) => Promise<Row[]>;
  applyLaunchMode: (r: Row[], launch: boolean) => Row[];
  exitCode: (r: Row[]) => number;
  formatTable: (r: Row[]) => string;
};
type HeadersLib = {
  buildHeadersFile: (o: { hashes: string[]; supabaseUrl?: string }) => string;
  parseHeadersFile: (t: string) => unknown;
  headersFor: (rules: unknown, path: string) => Record<string, string>;
};
const load = () => import(/* @vite-ignore */ pathToFileURL(SCRIPT).href) as Promise<Mod>;
const loadHeaders = () =>
  import(/* @vite-ignore */ pathToFileURL(HEADERS_LIB).href) as Promise<HeadersLib>;

const SUPABASE_URL = 'https://abcdefghijklmnopqrst.supabase.co';
const SUPABASE_KEY = 'sb_publishable_SECRET-LOOKING-KEY-VALUE';
const GH_TOKEN = 'ghp_TOKEN-THAT-MUST-NOT-LEAK';
const CF_TOKEN = 'cf-TOKEN-THAT-MUST-NOT-LEAK';
const SB_PAT = 'sbp_PAT-THAT-MUST-NOT-LEAK';

const byId = (rows: Row[], id: string) => rows.find((r) => r.id === id);
const statusOf = (rows: Row[], id: string) => byId(rows, id)?.status;

async function productionHeaders(supabaseUrl = SUPABASE_URL) {
  const lib = await loadHeaders();
  const text = lib.buildHeadersFile({ hashes: ["'sha256-AAAA'", "'sha256-BBBB'"], supabaseUrl });
  return lib.headersFor(lib.parseHeadersFile(text), '/');
}

describe('parseArgs', () => {
  it('defaults to the pre-cutover phase on the JustSplit repository', async () => {
    const { parseArgs } = await load();
    expect(parseArgs([])).toEqual({
      phase: 'pre',
      launch: false,
      json: false,
      help: false,
      repo: 'ArtemioPadilla/JustSplit',
    });
  });

  it('accepts --phase post, --phase=post, --launch, --json and --repo', async () => {
    const { parseArgs } = await load();
    expect(parseArgs(['--phase', 'post']).phase).toBe('post');
    expect(parseArgs(['--phase=post', '--launch', '--json', '--repo=o/r'])).toMatchObject({
      phase: 'post',
      launch: true,
      json: true,
      repo: 'o/r',
    });
  });

  it('refuses an unknown phase, an unknown flag and a malformed repo', async () => {
    const { parseArgs } = await load();
    expect(() => parseArgs(['--phase', 'during'])).toThrow(/pre or post/);
    expect(() => parseArgs(['--force'])).toThrow(/unknown argument/);
    expect(() => parseArgs(['--repo', 'o/r; rm -rf'])).toThrow(/owner\/name/);
    expect(() => parseArgs(['--phase'])).toThrow(/needs a value/);
  });
});

describe('evaluateSecrets / evaluateVariables (names only, values never printed)', () => {
  it('passes when the three cutover secrets exist and fails per missing one', async () => {
    const { evaluateSecrets } = await load();
    expect(
      evaluateSecrets(['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'SUPABASE_DB_URL']).map(
        (r) => r.status,
      ),
    ).toEqual(['PASS', 'PASS', 'PASS']);
    const rows = evaluateSecrets(['CLOUDFLARE_ACCOUNT_ID']);
    expect(statusOf(rows, 'github.secret.CLOUDFLARE_API_TOKEN')).toBe('FAIL');
    expect(statusOf(rows, 'github.secret.SUPABASE_DB_URL')).toBe('FAIL');
  });

  it('warns about leftover Firebase service-account secrets', async () => {
    const { evaluateSecrets } = await load();
    const row = byId(
      evaluateSecrets(['FIREBASE_SERVICE_ACCOUNT_JUSTSPLIT_EEF51']),
      'github.secret.FIREBASE_SERVICE_ACCOUNT*',
    );
    expect(row).toMatchObject({ status: 'WARN', gate: 'info' });
  });

  it('checks the Supabase pair without echoing the key, and flags Google on and ASTRO_BASE', async () => {
    const { evaluateVariables } = await load();
    const rows = evaluateVariables([
      { name: 'PUBLIC_SUPABASE_URL', value: SUPABASE_URL },
      { name: 'PUBLIC_SUPABASE_KEY', value: SUPABASE_KEY },
      { name: 'PUBLIC_AUTH_GOOGLE', value: 'true' },
      { name: 'ASTRO_BASE', value: '/JustSplit' },
    ]);
    expect(statusOf(rows, 'github.variable.PUBLIC_SUPABASE_URL')).toBe('PASS');
    expect(statusOf(rows, 'github.variable.PUBLIC_SUPABASE_KEY')).toBe('PASS');
    expect(statusOf(rows, 'github.variable.PUBLIC_SUPABASE_URL.https')).toBe('PASS');
    expect(statusOf(rows, 'github.variable.PUBLIC_AUTH_GOOGLE')).toBe('FAIL');
    expect(statusOf(rows, 'github.variable.ASTRO_BASE')).toBe('WARN');
    expect(JSON.stringify(rows)).not.toContain(SUPABASE_KEY);
  });

  it('fails an empty or non-https Supabase URL, hiding the value', async () => {
    const { evaluateVariables } = await load();
    expect(
      statusOf(
        evaluateVariables([{ name: 'PUBLIC_SUPABASE_URL', value: '' }]),
        'github.variable.PUBLIC_SUPABASE_URL',
      ),
    ).toBe('FAIL');
    expect(
      statusOf(
        evaluateVariables([{ name: 'PUBLIC_SUPABASE_URL', value: 'http://127.0.0.1:54321' }]),
        'github.variable.PUBLIC_SUPABASE_URL.https',
      ),
    ).toBe('FAIL');
    const bad = evaluateVariables([{ name: 'PUBLIC_SUPABASE_URL', value: 'not a url zzsecretzz' }]);
    expect(statusOf(bad, 'github.variable.PUBLIC_SUPABASE_URL.https')).toBe('FAIL');
    expect(JSON.stringify(bad)).not.toContain('zzsecretzz');
  });

  it('on the hub backend needs no Supabase pair, only the CyberEco client on and the notice (ADR 0034)', async () => {
    const { evaluateVariables } = await load();
    const ok = evaluateVariables([
      { name: 'PUBLIC_JUSTSPLIT_BACKEND', value: 'hub' },
      { name: 'PUBLIC_CYBERECO_CONNECT', value: 'true' },
      { name: 'PUBLIC_CYBERECO_GROUPS_NOTICE_VERSION', value: 'grupos-2027-01-01' },
      { name: 'PUBLIC_CYBERECO_GROUPS_NOTICE_SHA256', value: 'a'.repeat(64) },
    ]);
    expect(ok.every((r) => r.status === 'PASS')).toBe(true);
    expect(ok.some((r) => r.id.startsWith('github.variable.PUBLIC_SUPABASE'))).toBe(false);
    const off = evaluateVariables([{ name: 'PUBLIC_JUSTSPLIT_BACKEND', value: 'hub' }]);
    expect(statusOf(off, 'github.variable.PUBLIC_CYBERECO_CONNECT')).toBe('FAIL');
    expect(statusOf(off, 'github.variable.PUBLIC_CYBERECO_GROUPS_NOTICE_SHA256')).toBe('FAIL');
  });
});

describe('evaluateProtection (main)', () => {
  const good = {
    required_status_checks: {
      strict: true,
      contexts: ['Build & Check', 'RLS & contract (supabase start)'],
    },
    required_pull_request_reviews: { required_approving_review_count: 0 },
    required_linear_history: { enabled: false },
    allow_force_pushes: { enabled: false },
    allow_deletions: { enabled: false },
  };

  it('warns before the cutover and fails after it when main is unprotected', async () => {
    const { evaluateProtection } = await load();
    expect(evaluateProtection(null, 'pre')[0]).toMatchObject({ status: 'WARN', step: 'C3' });
    expect(evaluateProtection(null, 'post')[0]).toMatchObject({ status: 'FAIL', step: 'C3' });
  });

  it('passes the owner-decided settings (PR + the two required checks, merge commits allowed)', async () => {
    const { evaluateProtection } = await load();
    const rows = evaluateProtection(good, 'pre');
    expect(rows.every((r) => r.status === 'PASS')).toBe(true);
    // The `checks` form of the API is accepted too.
    const viaChecks = {
      ...good,
      required_status_checks: {
        checks: [{ context: 'Build & Check' }, { context: 'RLS & contract (supabase start)' }],
      },
    };
    expect(statusOf(evaluateProtection(viaChecks, 'pre'), 'github.main.protection.checks')).toBe(
      'PASS',
    );
  });

  it('fails a missing required check, linear history (it forbids the merge commit), force pushes', async () => {
    const { evaluateProtection } = await load();
    const rows = evaluateProtection(
      {
        ...good,
        required_status_checks: { contexts: ['Build & Check'] },
        required_linear_history: { enabled: true },
        allow_force_pushes: { enabled: true },
      },
      'post',
    );
    expect(byId(rows, 'github.main.protection.checks')?.detail).toContain(
      'RLS & contract (supabase start)',
    );
    expect(statusOf(rows, 'github.main.protection.linear-history')).toBe('FAIL');
    expect(statusOf(rows, 'github.main.protection.force-push')).toBe('FAIL');
  });

  it('warns that required approvals lock a solo owner out', async () => {
    const { evaluateProtection } = await load();
    const rows = evaluateProtection(
      { ...good, required_pull_request_reviews: { required_approving_review_count: 1 } },
      'pre',
    );
    expect(statusOf(rows, 'github.main.protection.approvals')).toBe('WARN');
  });
});

describe('evaluateSecurityHeaders (ADR 0016 on a live response)', () => {
  it('passes the headers the build generates (the real _headers for /)', async () => {
    const { evaluateSecurityHeaders } = await load();
    const rows = evaluateSecurityHeaders(await productionHeaders(), {
      label: 'production',
      supabaseUrl: SUPABASE_URL,
    });
    expect(rows.map((r) => [r.id, r.status])).toEqual([
      ['headers.production.csp', 'PASS'],
      ['headers.production.hsts', 'PASS'],
      ['headers.production.x-frame-options', 'PASS'],
      ['headers.production.nosniff', 'PASS'],
    ]);
    // Also through a real Headers object, as fetch returns it.
    const viaHeaders = evaluateSecurityHeaders(new Headers(await productionHeaders()), {
      label: 'p',
      supabaseUrl: SUPABASE_URL,
    });
    expect(viaHeaders.every((r) => r.status === 'PASS')).toBe(true);
  });

  it('fails a build deployed without the Supabase URL (no project origin in connect-src)', async () => {
    const { evaluateSecurityHeaders } = await load();
    const rows = evaluateSecurityHeaders(await productionHeaders(''), {
      label: 'preview',
      supabaseUrl: SUPABASE_URL,
    });
    expect(byId(rows, 'headers.preview.csp')).toMatchObject({ status: 'FAIL' });
    expect(byId(rows, 'headers.preview.csp')?.detail).toMatch(/Supabase https origin/);
  });

  it('fails a missing or report-only CSP, unsafe-eval / unsafe-inline scripts, weak HSTS', async () => {
    const { evaluateSecurityHeaders } = await load();
    expect(byId(evaluateSecurityHeaders({}, { label: 'x' }), 'headers.x.csp')?.detail).toMatch(
      /no Content-Security-Policy/,
    );
    expect(
      byId(
        evaluateSecurityHeaders(
          { 'content-security-policy-report-only': "default-src 'self'" },
          { label: 'x' },
        ),
        'headers.x.csp',
      )?.detail,
    ).toMatch(/Report-Only/);
    const loose = evaluateSecurityHeaders(
      {
        'content-security-policy':
          "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; frame-ancestors 'self'",
        'strict-transport-security': 'max-age=300',
      },
      { label: 'x' },
    );
    const csp = byId(loose, 'headers.x.csp');
    expect(csp?.status).toBe('FAIL');
    expect(csp?.detail).toMatch(/unsafe-inline/);
    expect(csp?.detail).toMatch(/unsafe-eval/);
    expect(csp?.detail).toMatch(/frame-ancestors/);
    expect(statusOf(loose, 'headers.x.hsts')).toBe('FAIL');
    expect(statusOf(loose, 'headers.x.x-frame-options')).toBe('FAIL');
    expect(statusOf(loose, 'headers.x.nosniff')).toBe('FAIL');
  });

  it('reports X-Robots-Tag as information (expected on previews only)', async () => {
    const { evaluateSecurityHeaders } = await load();
    const rows = evaluateSecurityHeaders(
      { ...(await productionHeaders()), 'x-robots-tag': 'noindex' },
      { label: 'preview' },
    );
    expect(byId(rows, 'headers.preview.x-robots-tag')).toMatchObject({
      status: 'WARN',
      gate: 'info',
    });
  });
});

describe('Supabase auth evaluators', () => {
  it('public settings: email on, Google off, sign-ups open; email confirmation is a launch gate', async () => {
    const { evaluatePublicAuthSettings } = await load();
    const ok = evaluatePublicAuthSettings({
      external: { email: true, google: false },
      disable_signup: false,
      mailer_autoconfirm: false,
    });
    expect(ok.every((r) => r.status === 'PASS')).toBe(true);
    const bad = evaluatePublicAuthSettings({
      external: { email: false, google: true },
      disable_signup: true,
      mailer_autoconfirm: true,
    });
    expect(bad.map((r) => r.status)).toEqual(['FAIL', 'FAIL', 'FAIL', 'FAIL']);
    expect(byId(bad, 'supabase.settings.email-confirmation')).toMatchObject({
      gate: 'launch',
      step: 'L2',
    });
  });

  const goodConfig = {
    site_url: 'https://split.cybere.co',
    uri_allow_list:
      'https://split.cybere.co/auth/callback/,https://*.justsplit.pages.dev/auth/callback/',
    external_google_enabled: false,
    disable_signup: false,
    security_captcha_enabled: false,
    password_min_length: 8,
    mailer_autoconfirm: false,
    mailer_secure_email_change_enabled: true,
    smtp_host: 'smtp.example.com',
    smtp_admin_email: 'no-reply@cybere.co',
    rate_limit_email_sent: 60,
  };

  it('management config: the production settings of the runbook pass', async () => {
    const { evaluateAuthConfig } = await load();
    const rows = evaluateAuthConfig(goodConfig);
    expect(rows.filter((r) => r.status !== 'PASS')).toEqual([]);
  });

  it('management config: wrong Site URL, missing callback, CAPTCHA, no SMTP, local redirects', async () => {
    const { evaluateAuthConfig } = await load();
    const rows = evaluateAuthConfig({
      ...goodConfig,
      site_url: 'http://localhost:3000',
      uri_allow_list: 'http://localhost:3000/**',
      security_captcha_enabled: true,
      smtp_host: '',
      password_min_length: 6,
      mailer_autoconfirm: true,
    });
    expect(statusOf(rows, 'supabase.config.site-url')).toBe('FAIL');
    expect(statusOf(rows, 'supabase.config.redirect.production')).toBe('FAIL');
    expect(statusOf(rows, 'supabase.config.redirect.previews')).toBe('WARN');
    expect(statusOf(rows, 'supabase.config.redirect.localhost')).toBe('WARN');
    expect(statusOf(rows, 'supabase.config.captcha')).toBe('FAIL');
    expect(statusOf(rows, 'supabase.config.password-length')).toBe('WARN');
    expect(byId(rows, 'supabase.config.smtp')).toMatchObject({ status: 'FAIL', gate: 'launch' });
    expect(byId(rows, 'supabase.config.email-confirmation')).toMatchObject({
      status: 'FAIL',
      gate: 'launch',
    });
    expect(byId(rows, 'supabase.config.rate-limit.email')).toBeUndefined(); // only judged once SMTP exists
  });

  it('management config: a low email rate limit with SMTP is a launch failure', async () => {
    const { evaluateAuthConfig } = await load();
    expect(
      byId(
        evaluateAuthConfig({ ...goodConfig, rate_limit_email_sent: 2 }),
        'supabase.config.rate-limit.email',
      ),
    ).toMatchObject({ status: 'FAIL', gate: 'launch' });
  });
});

describe('helpers', () => {
  it('isCloudflareIp knows the proxied ranges', async () => {
    const { isCloudflareIp } = await load();
    expect(isCloudflareIp('104.21.56.191')).toBe(true);
    expect(isCloudflareIp('172.67.155.206')).toBe(true);
    expect(isCloudflareIp('2606:4700:3030::6815:38bf')).toBe(true);
    expect(isCloudflareIp('185.199.108.153')).toBe(false); // GitHub Pages
    expect(isCloudflareIp('8.8.8.8')).toBe(false);
  });

  it('canonicalHref reads the canonical link in either attribute order', async () => {
    const { canonicalHref } = await load();
    expect(
      canonicalHref('<head><link rel="canonical" href="https://split.cybere.co/"></head>'),
    ).toBe('https://split.cybere.co/');
    expect(canonicalHref("<link href='https://x.pages.dev/' rel=canonical>")).toBe(
      'https://x.pages.dev/',
    );
    expect(canonicalHref('<link rel="icon" href="/favicon.svg">')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// A fake world for runPreflight
// ---------------------------------------------------------------------------

type World = {
  dns: Record<string, string[]>;
  redirect: { status: number; location?: string };
  secrets: string[];
  variables: { name: string; value: string }[];
  protection: unknown | null;
  tagSha: string | null;
  mainSha: string;
  behindBy: number;
  openPrs: { number: number; head: { ref: string } }[];
  deploySkipped: boolean;
  siteHeaders: Record<string, string>;
  siteStatus: number;
  authSettings: unknown;
  authConfig: Record<string, unknown>;
  cfProject: { production_branch: string; subdomain: string } | null;
  cfDomainStatus: string | null;
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function fakeFetch(
  world: World,
  calls: { url: string; method: string; headers: Record<string, string> }[],
) {
  return async (url: string, init: { method: string; headers: Record<string, string> }) => {
    calls.push({ url, method: init.method, headers: init.headers });
    const u = new URL(url);
    if (u.host === 'cloudflare-dns.com') {
      const name = u.searchParams.get('name')!;
      const type = u.searchParams.get('type');
      const addrs = (world.dns[name] ?? []).filter((a) =>
        type === 'AAAA' ? a.includes(':') : !a.includes(':'),
      );
      return json(
        addrs.length
          ? {
              Status: 0,
              Answer: addrs.map((data) => ({ name, type: type === 'AAAA' ? 28 : 1, data })),
            }
          : { Status: 3 },
      );
    }
    if (u.host === 'api.github.com') {
      const path = u.pathname.replace('/repos/ArtemioPadilla/JustSplit', '');
      if (path === '') return json({ private: false, allow_merge_commit: true });
      if (path === '/actions/secrets')
        return json({ secrets: world.secrets.map((name) => ({ name })) });
      if (path === '/actions/variables') return json({ variables: world.variables });
      if (path === '/environments') return json({ environments: [] });
      if (path === '/branches/main') return json({ commit: { sha: world.mainSha } });
      if (path === '/git/ref/tags/next-final')
        return world.tagSha
          ? json({ object: { type: 'commit', sha: world.tagSha } })
          : json({ message: 'Not Found' }, 404);
      if (path === '/compare/main...inceptor')
        return json({ behind_by: world.behindBy, ahead_by: 34 });
      if (path.startsWith('/compare/')) return json({ behind_by: 0, ahead_by: 1 });
      if (path === '/pulls') return json(world.openPrs);
      if (path.startsWith('/commits/') && path.endsWith('/check-runs')) {
        return json({
          check_runs: [
            {
              id: 1,
              name: 'Build & Check',
              status: 'completed',
              conclusion: 'success',
              started_at: '2026-11-01',
            },
            {
              id: 2,
              name: 'RLS & contract (supabase start)',
              status: 'completed',
              conclusion: 'success',
              started_at: '2026-11-01',
            },
            {
              id: 3,
              name: 'Deploy / Cloudflare Pages',
              status: 'completed',
              conclusion: 'success',
              started_at: '2026-11-01',
            },
          ],
        });
      }
      if (path === '/check-runs/3/annotations') {
        return json(
          world.deploySkipped
            ? [
                {
                  annotation_level: 'warning',
                  message:
                    'Cloudflare credentials not set yet: preview deploy skipped (SETUP.md, owner steps)',
                },
              ]
            : [],
        );
      }
      if (path === '/branches/main/protection')
        return world.protection
          ? json(world.protection)
          : json({ message: 'Branch not protected' }, 404);
      return json({ message: `unexpected ${path}` }, 500);
    }
    if (u.host === 'api.cloudflare.com') {
      if (!world.cfProject) return json({ success: false }, 404);
      if (u.pathname.endsWith('/domains'))
        return json({
          success: true,
          result: world.cfDomainStatus
            ? [{ name: 'split.cybere.co', status: world.cfDomainStatus }]
            : [],
        });
      return json({ success: true, result: world.cfProject });
    }
    if (u.host === 'justsplit.cybere.co') {
      return new Response(null, {
        status: world.redirect.status,
        headers: world.redirect.location ? { location: world.redirect.location } : {},
      });
    }
    if (u.host.endsWith('justsplit.pages.dev') || u.host === 'split.cybere.co') {
      if (u.pathname === '/expenses/abc') return new Response('shell', { status: 404 });
      return new Response(
        '<html><head><link rel="canonical" href="https://split.cybere.co/"></head></html>',
        { status: world.siteStatus, headers: world.siteHeaders },
      );
    }
    if (u.host === 'abcdefghijklmnopqrst.supabase.co') return json(world.authSettings);
    if (u.host === 'api.supabase.com') return json(world.authConfig);
    throw new Error(`fake fetch: unexpected ${url}`);
  };
}

const noDns = { resolve4: async () => [], resolve6: async () => [] };

async function readyWorld(): Promise<World> {
  return {
    dns: {
      'split.cybere.co': ['104.21.56.191', '2606:4700:3030::6815:38bf'],
      'justsplit.cybere.co': ['172.67.155.206'],
    },
    redirect: { status: 301, location: 'https://split.cybere.co/expenses/list/?a=1' },
    secrets: [
      'CLOUDFLARE_API_TOKEN',
      'CLOUDFLARE_ACCOUNT_ID',
      'SUPABASE_DB_URL',
      'ANTHROPIC_API_KEY',
    ],
    variables: [
      { name: 'PUBLIC_SUPABASE_URL', value: SUPABASE_URL },
      { name: 'PUBLIC_SUPABASE_KEY', value: SUPABASE_KEY },
    ],
    protection: {
      required_status_checks: { contexts: ['Build & Check', 'RLS & contract (supabase start)'] },
      required_pull_request_reviews: { required_approving_review_count: 0 },
      required_linear_history: { enabled: false },
    },
    tagSha: '0b7fe92eb1c9bee3b5621850960a965285a55d08',
    mainSha: '0b7fe92eb1c9bee3b5621850960a965285a55d08',
    behindBy: 0,
    openPrs: [],
    deploySkipped: false,
    siteHeaders: await productionHeaders(),
    siteStatus: 200,
    authSettings: {
      external: { email: true, google: false },
      disable_signup: false,
      mailer_autoconfirm: false,
    },
    authConfig: {
      site_url: 'https://split.cybere.co',
      uri_allow_list:
        'https://split.cybere.co/auth/callback/,https://*.justsplit.pages.dev/auth/callback/',
      password_min_length: 8,
      mailer_autoconfirm: false,
      smtp_host: 'smtp.example.com',
      rate_limit_email_sent: 60,
    },
    cfProject: { production_branch: 'main', subdomain: 'justsplit.pages.dev' },
    cfDomainStatus: 'active',
  };
}

const fullEnv = {
  CLOUDFLARE_API_TOKEN: CF_TOKEN,
  CLOUDFLARE_ACCOUNT_ID: 'acct123',
  SUPABASE_ACCESS_TOKEN: SB_PAT,
};

describe('runPreflight', () => {
  it('a ready world: no blocking failure, every request is a GET, no secret value printed', async () => {
    const { runPreflight, applyLaunchMode, exitCode, formatTable } = await load();
    const calls: { url: string; method: string; headers: Record<string, string> }[] = [];
    const rows = applyLaunchMode(
      await runPreflight(
        { phase: 'pre', repo: 'ArtemioPadilla/JustSplit' },
        {
          fetch: fakeFetch(await readyWorld(), calls),
          env: fullEnv,
          ghToken: () => GH_TOKEN,
          dns: noDns,
        },
      ),
      true,
    );
    expect(rows.filter((r) => r.status === 'FAIL')).toEqual([]);
    expect(exitCode(rows)).toBe(0);
    expect(new Set(calls.map((c) => c.method))).toEqual(new Set(['GET']));
    for (const id of [
      'github.secret.CLOUDFLARE_API_TOKEN',
      'github.ancestry',
      'github.tag',
      'cloudflare.project.production-branch',
      'cloudflare.domain',
      'dns.split.cybere.co',
      'dns.justsplit.cybere.co',
      'http.redirect',
      'http.preview',
      'headers.preview.csp',
      'http.preview.404',
      'supabase.settings.email-confirmation',
      'supabase.config.smtp',
    ]) {
      expect(statusOf(rows, id), id).toBe('PASS');
    }
    const printed = formatTable(rows) + JSON.stringify(rows);
    for (const secret of [SUPABASE_KEY, GH_TOKEN, CF_TOKEN, SB_PAT])
      expect(printed).not.toContain(secret);
    // The tokens only ever go to their own API.
    for (const c of calls) {
      const sent = JSON.stringify(c.headers);
      if (sent.includes(GH_TOKEN)) expect(new URL(c.url).host).toBe('api.github.com');
      if (sent.includes(CF_TOKEN)) expect(new URL(c.url).host).toBe('api.cloudflare.com');
      if (sent.includes(SB_PAT)) expect(new URL(c.url).host).toBe('api.supabase.com');
      if (sent.includes(SUPABASE_KEY))
        expect(new URL(c.url).host).toBe('abcdefghijklmnopqrst.supabase.co');
    }
  });

  it('the state found on 2026-11-29 is blocked, with each cause named', async () => {
    const { runPreflight, applyLaunchMode, exitCode, formatTable } = await load();
    const world: World = {
      ...(await readyWorld()),
      dns: {},
      redirect: { status: 0 },
      secrets: ['ANTHROPIC_API_KEY', 'FIREBASE_SERVICE_ACCOUNT_JUSTSPLIT_EEF51'],
      variables: [],
      protection: null,
      tagSha: null,
      openPrs: [
        { number: 1, head: { ref: 'feat/nx-refactor' } },
        { number: 50, head: { ref: 'dependabot/x' } },
      ],
      deploySkipped: true,
    };
    const calls: { url: string; method: string; headers: Record<string, string> }[] = [];
    const fetch = fakeFetch(world, calls);
    const unreachable = async (
      url: string,
      init: { method: string; headers: Record<string, string> },
    ) => {
      if (/pages\.dev|split\.cybere\.co|justsplit\.cybere\.co/.test(new URL(url).host))
        throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
      return fetch(url, init);
    };
    const rows = applyLaunchMode(
      await runPreflight(
        { phase: 'pre', repo: 'ArtemioPadilla/JustSplit' },
        { fetch: unreachable, env: {}, ghToken: () => GH_TOKEN, dns: noDns },
      ),
      false,
    );
    expect(exitCode(rows)).toBe(1);
    expect(statusOf(rows, 'github.secret.CLOUDFLARE_API_TOKEN')).toBe('FAIL');
    expect(statusOf(rows, 'github.variable.PUBLIC_SUPABASE_URL')).toBe('FAIL');
    expect(statusOf(rows, 'github.secret.FIREBASE_SERVICE_ACCOUNT*')).toBe('WARN');
    expect(byId(rows, 'github.ci.inceptor.Deploy / Cloudflare Pages')?.detail).toMatch(/SKIPPED/);
    expect(statusOf(rows, 'dns.split.cybere.co')).toBe('FAIL');
    expect(statusOf(rows, 'dns.justsplit.cybere.co')).toBe('FAIL');
    expect(byId(rows, 'http.preview')).toMatchObject({ detail: 'ENOTFOUND', step: 'P4' });
    expect(statusOf(rows, 'github.main.protection')).toBe('WARN');
    expect(statusOf(rows, 'github.tag')).toBe('WARN');
    expect(byId(rows, 'github.open-prs')?.detail).toContain('#1, #50');
    expect(statusOf(rows, 'github.repo.visibility')).toBe('WARN');
    expect(statusOf(rows, 'cloudflare.project')).toBe('SKIP');
    expect(statusOf(rows, 'supabase.settings')).toBe('SKIP');
    expect(formatTable(rows)).toMatch(/BLOCKED/);
  });

  it('fails when main moved after tagging, or main is no longer an ancestor of inceptor', async () => {
    const { runPreflight } = await load();
    const world = {
      ...(await readyWorld()),
      tagSha: '1111111111111111111111111111111111111111',
      behindBy: 2,
    };
    const rows = await runPreflight(
      { phase: 'pre', repo: 'ArtemioPadilla/JustSplit' },
      { fetch: fakeFetch(world, []), env: {}, ghToken: () => GH_TOKEN, dns: noDns },
    );
    expect(byId(rows, 'github.tag')?.detail).toMatch(/main moved/);
    expect(statusOf(rows, 'github.ancestry')).toBe('FAIL');
  });

  it('Cloudflare: a wrong production branch, a taken subdomain or a pending domain fail', async () => {
    const { runPreflight } = await load();
    const world = {
      ...(await readyWorld()),
      cfProject: { production_branch: 'inceptor', subdomain: 'justsplit-4xy.pages.dev' },
      cfDomainStatus: 'pending',
    };
    const rows = await runPreflight(
      { phase: 'pre', repo: 'ArtemioPadilla/JustSplit' },
      { fetch: fakeFetch(world, []), env: fullEnv, ghToken: () => GH_TOKEN, dns: noDns },
    );
    expect(statusOf(rows, 'cloudflare.project.production-branch')).toBe('FAIL');
    expect(statusOf(rows, 'cloudflare.project.subdomain')).toBe('FAIL');
    expect(byId(rows, 'cloudflare.domain')?.detail).toMatch(/pending/);
  });

  it('post phase: checks production, the pages.dev alias and that main is protected', async () => {
    const { runPreflight } = await load();
    const calls: { url: string; method: string; headers: Record<string, string> }[] = [];
    const rows = await runPreflight(
      { phase: 'post', repo: 'ArtemioPadilla/JustSplit' },
      {
        fetch: fakeFetch({ ...(await readyWorld()), protection: null }, calls),
        env: {},
        ghToken: () => GH_TOKEN,
        dns: noDns,
      },
    );
    expect(statusOf(rows, 'http.production')).toBe('PASS');
    expect(statusOf(rows, 'headers.production.csp')).toBe('PASS');
    expect(statusOf(rows, 'http.pages-dev')).toBe('PASS');
    expect(statusOf(rows, 'github.main.protection')).toBe('FAIL');
    expect(statusOf(rows, 'github.ci.main.Build & Check')).toBe('PASS');
    expect(byId(rows, 'github.ancestry')).toBeUndefined();
    expect(calls.some((c) => c.url.startsWith('https://split.cybere.co/'))).toBe(true);
  });

  it('without a GitHub token the GitHub checks are skipped, not guessed', async () => {
    const { runPreflight } = await load();
    const calls: { url: string; method: string; headers: Record<string, string> }[] = [];
    const rows = await runPreflight(
      { phase: 'pre', repo: 'ArtemioPadilla/JustSplit' },
      { fetch: fakeFetch(await readyWorld(), calls), env: {}, ghToken: () => null, dns: noDns },
    );
    expect(statusOf(rows, 'github')).toBe('SKIP');
    expect(calls.some((c) => c.url.includes('api.github.com'))).toBe(false);
  });
});

describe('launch mode and exit code', () => {
  const rows: Row[] = [
    { id: 'a', status: 'PASS', gate: 'cutover', detail: '', step: '' },
    { id: 'smtp', status: 'FAIL', gate: 'launch', detail: 'no SMTP', step: 'L1' },
    { id: 'i', status: 'WARN', gate: 'info', detail: '', step: '' },
  ];

  it('a failing launch gate is a warning unless --launch', async () => {
    const { applyLaunchMode, exitCode } = await load();
    const relaxed = applyLaunchMode(rows, false);
    expect(byId(relaxed, 'smtp')).toMatchObject({ status: 'WARN', detail: 'launch gate: no SMTP' });
    expect(exitCode(relaxed)).toBe(0);
    expect(exitCode(applyLaunchMode(rows, true))).toBe(1);
  });

  it('prints an aligned table with a summary line', async () => {
    const { formatTable } = await load();
    const text = formatTable(rows);
    expect(text.split('\n')[0]).toMatch(/^STATUS\s+GATE\s+CHECK\s+STEP\s+DETAIL$/);
    expect(text).toMatch(/1 pass, 1 fail, 1 warn, 0 skip/);
  });
});

describe('CLI', () => {
  it('--help exits 0 and an unknown flag exits 2', () => {
    expect(execFileSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8' })).toMatch(
      /Usage: node scripts\/cutover\/preflight\.mjs/,
    );
    const bad = spawnSync(process.execPath, [SCRIPT, '--nope'], { encoding: 'utf8' });
    expect(bad.status).toBe(2);
    expect(bad.stderr).toMatch(/unknown argument/);
  });
});
