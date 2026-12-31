#!/usr/bin/env node
/**
 * Cutover preflight (plan B20, docs/runbooks/cutover.md, ADR 0009).
 *
 * Checks every precondition of the `inceptor` -> `main` cutover that can be
 * verified READ-ONLY from a terminal, and prints a pass/fail table:
 *
 *   - GitHub: the required Actions secrets and variables exist (secret NAMES
 *     only; the API never returns a secret value and this script never prints a
 *     variable value except the Supabase host), merge commits are allowed, `main`
 *     is still an ancestor of `inceptor`, the `next-final` tag, `main` protection,
 *     the latest `inceptor` CI run (including whether the deploy was skipped for
 *     missing Cloudflare credentials), open PRs that would move `main`;
 *   - Cloudflare Pages: the project `justsplit` exists with production branch
 *     `main`, `*.justsplit.pages.dev` is its subdomain, `split.cybere.co` is an
 *     active custom domain (API token optional), the preview answers;
 *   - DNS: `split.cybere.co` and the `justsplit.cybere.co` placeholder resolve
 *     to Cloudflare; the redirect answers 301 to the same path and query;
 *   - the live `_headers`: enforced CSP, HSTS, frame denial and nosniff on the
 *     preview (before) or production (`--phase post`), the 404 shell, the
 *     canonical link;
 *   - Supabase Auth: the public settings endpoint (email on, Google off, sign-up
 *     open, email confirmation) and, with a personal access token, the project's
 *     auth config (Site URL, redirect allow-list, SMTP, rate limits, password
 *     length, CAPTCHA).
 *
 * Every request is a GET (a unit test pins that) and nothing is written
 * anywhere. Inputs, all optional (a missing input turns its checks into SKIP,
 * never into a guess):
 *
 *   GH_TOKEN / GITHUB_TOKEN   else `gh auth token`; listing secrets needs a token
 *                             with admin on the repository (the owner's `gh`)
 *   CLOUDFLARE_API_TOKEN      the Pages:Edit token (it can read the project)
 *   CLOUDFLARE_ACCOUNT_ID
 *   PUBLIC_SUPABASE_URL       else the repository variable of the same name
 *   PUBLIC_SUPABASE_KEY       else the repository variable (publishable key)
 *   SUPABASE_ACCESS_TOKEN     a Supabase personal access token, for the auth
 *                             config (GET only; revoke it after the run)
 *   SUPABASE_PROJECT_REF      only if the project URL is not <ref>.supabase.co
 *
 * Usage:
 *   node scripts/cutover/preflight.mjs                 # before the cutover
 *   node scripts/cutover/preflight.mjs --phase post    # after the merge deployed
 *   node scripts/cutover/preflight.mjs --launch        # launch gates block too
 *   node scripts/cutover/preflight.mjs --json          # machine-readable
 *
 * Exit code 1 when a `cutover` gate fails (or a `launch` gate with --launch).
 * Behind an HTTPS proxy on Node 22, run with NODE_USE_ENV_PROXY=1.
 */
import { execFileSync } from 'node:child_process';
import { promises as nodeDns } from 'node:dns';
import { pathToFileURL } from 'node:url';
import { supabaseOrigins } from '../lib/pages-headers.mjs';

export const DEFAULTS = Object.freeze({
  repo: 'ArtemioPadilla/JustSplit',
  project: 'justsplit',
  origin: 'https://split.cybere.co',
  redirectHost: 'justsplit.cybere.co',
  pagesSubdomain: 'justsplit.pages.dev',
  previewBranch: 'inceptor',
  tag: 'next-final',
});

/** Secrets the cutover needs (deploy.yml, db-migrate.yml). Names only. */
export const REQUIRED_SECRETS = Object.freeze([
  'CLOUDFLARE_API_TOKEN',
  'CLOUDFLARE_ACCOUNT_ID',
  'SUPABASE_DB_URL',
]);
/** Repository variables deploy.yml builds with (browser-public config). */
export const REQUIRED_VARIABLES = Object.freeze(['PUBLIC_SUPABASE_URL', 'PUBLIC_SUPABASE_KEY']);
/** The two required status checks on `main` (owner decision; plan B20). */
export const REQUIRED_CHECKS = Object.freeze(['Build & Check', 'RLS & contract (supabase start)']);
export const DEPLOY_CHECK = 'Deploy / Cloudflare Pages';

const UA = 'justsplit-cutover-preflight';
const TIMEOUT_MS = 15_000;

// Cloudflare's published IPv4 / IPv6 ranges (https://www.cloudflare.com/ips/).
// A proxied record resolves to one of these; anything else means the record is
// DNS-only or points somewhere else.
const CF_V4 = [
  '173.245.48.0/20',
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '141.101.64.0/18',
  '108.162.192.0/18',
  '190.93.240.0/20',
  '188.114.96.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '162.158.0.0/15',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '131.0.72.0/22',
];
const CF_V6_PREFIXES = [
  '2400:cb00:',
  '2606:4700:',
  '2803:f800:',
  '2405:b500:',
  '2405:8100:',
  '2a06:98c',
  '2c0f:f248:',
];

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

/**
 * One row. `gate`: `cutover` blocks the merge, `launch` blocks the public launch
 * (blocking only with --launch), `info` never blocks. `step` names the runbook
 * step that fixes it.
 */
export function result(id, status, detail, { gate = 'cutover', step = '' } = {}) {
  return { id, status, gate, detail, step };
}
const pass = (id, detail, o) => result(id, 'PASS', detail, o);
const fail = (id, detail, o) => result(id, 'FAIL', detail, o);
const warn = (id, detail, o) => result(id, 'WARN', detail, { gate: 'info', ...o });
const skip = (id, detail, o) => result(id, 'SKIP', detail, o);

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

export function parseArgs(argv) {
  const opts = { phase: 'pre', launch: false, json: false, help: false, repo: DEFAULTS.repo };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const v = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i];
      if (v === undefined || v === '') throw new Error(`preflight: ${arg} needs a value`);
      return v;
    };
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--launch') opts.launch = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--phase' || arg.startsWith('--phase=')) opts.phase = value();
    else if (arg === '--repo' || arg.startsWith('--repo=')) opts.repo = value();
    else throw new Error(`preflight: unknown argument ${JSON.stringify(arg)} (try --help)`);
  }
  if (opts.phase !== 'pre' && opts.phase !== 'post')
    throw new Error(`preflight: --phase must be pre or post, got ${JSON.stringify(opts.phase)}`);
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(opts.repo))
    throw new Error(`preflight: --repo must be owner/name, got ${JSON.stringify(opts.repo)}`);
  return opts;
}

// ---------------------------------------------------------------------------
// Pure evaluators (unit-tested without a network)
// ---------------------------------------------------------------------------

/** `names`: the secret names the API listed. */
export function evaluateSecrets(names) {
  const have = new Set(names);
  const out = REQUIRED_SECRETS.map((name) =>
    have.has(name)
      ? pass(`github.secret.${name}`, 'present', { step: 'P2' })
      : fail(`github.secret.${name}`, 'missing (Settings → Secrets and variables → Actions)', {
          step: 'P2',
        }),
  );
  const firebase = names.filter((n) => n.startsWith('FIREBASE_SERVICE_ACCOUNT'));
  if (firebase.length > 0) {
    out.push(
      warn(
        'github.secret.FIREBASE_SERVICE_ACCOUNT*',
        `still present: ${firebase.join(', ')} (delete; firebase-retirement.md step F6)`,
        { step: 'F6' },
      ),
    );
  }
  return out;
}

/**
 * `vars`: `[{ name, value }]`. Values are read for two decisions only (Google
 * off, the Supabase URL is an https URL) and are never echoed, except the host.
 */
export function evaluateVariables(vars) {
  const byName = new Map(vars.map((v) => [v.name, v.value ?? '']));
  // ADR 0034: on the hub backend deploy.yml needs no Supabase pair, only the CyberEco client on.
  if (byName.get('PUBLIC_JUSTSPLIT_BACKEND')?.trim() === 'hub') {
    return [
      pass('github.variable.PUBLIC_JUSTSPLIT_BACKEND', 'hub', { step: 'P2' }),
      byName.get('PUBLIC_CYBERECO_CONNECT') === 'true'
        ? pass('github.variable.PUBLIC_CYBERECO_CONNECT', 'true', { step: 'P2' })
        : fail(
            'github.variable.PUBLIC_CYBERECO_CONNECT',
            'must be true on the hub backend (deploy.yml refuses to build without it)',
            { step: 'P2' },
          ),
      ...['PUBLIC_CYBERECO_GROUPS_NOTICE_VERSION', 'PUBLIC_CYBERECO_GROUPS_NOTICE_SHA256'].map(
        (name) =>
          byName.get(name)
            ? pass(`github.variable.${name}`, 'present', { step: 'P2' })
            : fail(
                `github.variable.${name}`,
                'missing: creating or joining a group is refused until the groups notice is published',
                { step: 'P2' },
              ),
      ),
    ];
  }
  const out = REQUIRED_VARIABLES.map((name) =>
    byName.has(name) && byName.get(name) !== ''
      ? pass(`github.variable.${name}`, 'present', { step: 'P2' })
      : fail(
          `github.variable.${name}`,
          'missing or empty (deploy.yml refuses to build without it)',
          { step: 'P2' },
        ),
  );
  const url = byName.get('PUBLIC_SUPABASE_URL');
  if (url) {
    try {
      const origins = supabaseOrigins(url);
      out.push(
        origins.http.startsWith('https://')
          ? pass('github.variable.PUBLIC_SUPABASE_URL.https', `project host ${new URL(url).host}`, {
              step: 'P2',
            })
          : fail(
              'github.variable.PUBLIC_SUPABASE_URL.https',
              'not an https URL (production must use the hosted project)',
              { step: 'P2' },
            ),
      );
    } catch (error) {
      out.push(
        fail(
          'github.variable.PUBLIC_SUPABASE_URL.https',
          error.message.replace(/".*"/, '(value hidden)'),
          { step: 'P2' },
        ),
      );
    }
  }
  if (byName.has('PUBLIC_AUTH_GOOGLE') && byName.get('PUBLIC_AUTH_GOOGLE') === 'true') {
    out.push(
      fail(
        'github.variable.PUBLIC_AUTH_GOOGLE',
        "is 'true' but Google sign-in is off by owner decision (delete the variable)",
        { step: 'P2' },
      ),
    );
  }
  if (byName.has('ASTRO_BASE')) {
    out.push(
      warn(
        'github.variable.ASTRO_BASE',
        'obsolete since ADR 0016 (production is served from /): delete it',
        { step: 'P2' },
      ),
    );
  }
  return out;
}

/** Branch protection of `main` (`null` = not protected). */
export function evaluateProtection(protection, phase) {
  const id = 'github.main.protection';
  if (protection === null) {
    return [
      phase === 'post'
        ? fail(id, 'main is not protected', { step: 'C3' })
        : warn(
            id,
            'main is not protected yet (runbook step C3 does it before the cutover PR is opened)',
            { step: 'C3' },
          ),
    ];
  }
  const out = [];
  const contexts = new Set([
    ...(protection.required_status_checks?.contexts ?? []),
    ...(protection.required_status_checks?.checks ?? []).map((c) => c.context),
  ]);
  const missing = REQUIRED_CHECKS.filter((c) => !contexts.has(c));
  out.push(
    missing.length === 0
      ? pass(`${id}.checks`, `requires ${REQUIRED_CHECKS.map((c) => `"${c}"`).join(' and ')}`, {
          step: 'C3',
        })
      : fail(`${id}.checks`, `required checks missing: ${missing.join(', ')}`, { step: 'C3' }),
  );
  out.push(
    protection.required_pull_request_reviews
      ? pass(`${id}.pull-request`, 'a pull request is required', { step: 'C3' })
      : fail(`${id}.pull-request`, 'pull requests are not required', { step: 'C3' }),
  );
  const approvals = protection.required_pull_request_reviews?.required_approving_review_count ?? 0;
  if (approvals > 0) {
    out.push(
      warn(
        `${id}.approvals`,
        `${approvals} approval(s) required: a solo owner cannot approve their own PR`,
        { step: 'C3' },
      ),
    );
  }
  out.push(
    protection.required_linear_history?.enabled
      ? fail(
          `${id}.linear-history`,
          '"Require linear history" is on: it forbids the cutover merge commit',
          { step: 'C3' },
        )
      : pass(`${id}.linear-history`, 'merge commits allowed', { step: 'C3' }),
  );
  if (protection.allow_force_pushes?.enabled)
    out.push(fail(`${id}.force-push`, 'force pushes are allowed on main', { step: 'C3' }));
  if (protection.allow_deletions?.enabled)
    out.push(fail(`${id}.deletion`, 'main can be deleted', { step: 'C3' }));
  return out;
}

/** A Headers object or a plain object with lower-case keys -> lookup function. */
function headerGetter(headers) {
  if (headers && typeof headers.get === 'function') return (n) => headers.get(n);
  const lower = Object.fromEntries(
    Object.entries(headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
  );
  return (n) => lower[n.toLowerCase()] ?? null;
}

/** `default-src 'self'; script-src ...` -> Map(directive -> [sources]). */
export function parseCsp(text) {
  const map = new Map();
  for (const part of String(text ?? '').split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) map.set(name.toLowerCase(), sources);
  }
  return map;
}

/**
 * The ADR 0016 security headers on one live response. `supabaseUrl` (optional)
 * is what the build was configured with; its https and wss origins must be in
 * `connect-src`, or the deployed app cannot reach its own project.
 */
export function evaluateSecurityHeaders(headers, { label, supabaseUrl, step = 'P5' }) {
  const get = headerGetter(headers);
  const id = (s) => `headers.${label}.${s}`;
  const out = [];
  const csp = get('content-security-policy');
  if (!csp) {
    const ro = get('content-security-policy-report-only');
    out.push(
      fail(
        id('csp'),
        ro
          ? 'only a Report-Only CSP is sent (ADR 0016 requires an enforced one)'
          : 'no Content-Security-Policy header (is dist/_headers deployed?)',
        { step },
      ),
    );
  } else {
    const d = parseCsp(csp);
    const script = d.get('script-src') ?? d.get('default-src') ?? [];
    const problems = [];
    if (!script.includes("'self'")) problems.push("script-src lacks 'self'");
    if (script.includes("'unsafe-inline'")) problems.push("script-src allows 'unsafe-inline'");
    if (script.includes("'unsafe-eval'")) problems.push("script-src allows 'unsafe-eval'");
    if (!script.some((s) => s.startsWith("'sha256-")))
      problems.push('script-src has no sha256 hashes');
    if (!(d.get('frame-ancestors') ?? []).includes("'none'"))
      problems.push("frame-ancestors is not 'none'");
    if (!(d.get('object-src') ?? []).includes("'none'")) problems.push("object-src is not 'none'");
    if (supabaseUrl) {
      const origins = supabaseOrigins(supabaseUrl);
      const connect = d.get('connect-src') ?? [];
      if (origins && !connect.includes(origins.http))
        problems.push(
          'connect-src lacks the Supabase https origin (built without PUBLIC_SUPABASE_URL?)',
        );
      if (origins && !connect.includes(origins.ws))
        problems.push('connect-src lacks the Supabase wss origin (Realtime)');
    }
    out.push(
      problems.length === 0
        ? pass(
            id('csp'),
            `enforced; ${(d.get('script-src') ?? []).filter((s) => s.startsWith("'sha256-")).length} script hashes${supabaseUrl ? '; Supabase origins allowed' : ''}`,
            { step },
          )
        : fail(id('csp'), problems.join('; '), { step }),
    );
  }
  const hsts = get('strict-transport-security') ?? '';
  const maxAge = Number(/max-age=(\d+)/i.exec(hsts)?.[1] ?? 0);
  out.push(
    maxAge >= 31_536_000 && /includesubdomains/i.test(hsts)
      ? pass(id('hsts'), hsts, { step })
      : fail(id('hsts'), hsts ? `weak: ${hsts}` : 'no Strict-Transport-Security header', { step }),
  );
  const xfo = (get('x-frame-options') ?? '').toUpperCase();
  out.push(
    xfo === 'DENY'
      ? pass(id('x-frame-options'), 'DENY', { step })
      : fail(id('x-frame-options'), xfo ? `is ${xfo}` : 'missing', { step }),
  );
  const nosniff = (get('x-content-type-options') ?? '').toLowerCase();
  out.push(
    nosniff === 'nosniff'
      ? pass(id('nosniff'), 'nosniff', { step })
      : fail(id('nosniff'), 'X-Content-Type-Options: nosniff missing', { step }),
  );
  const robots = get('x-robots-tag');
  if (robots)
    out.push(
      warn(
        id('x-robots-tag'),
        `${robots} (expected on a *.pages.dev preview; must be absent on production)`,
        { step },
      ),
    );
  return out;
}

/** GET {project}/auth/v1/settings (public; needs only the publishable key). */
export function evaluatePublicAuthSettings(settings) {
  const id = (s) => `supabase.settings.${s}`;
  const ext = settings?.external ?? {};
  return [
    ext.email === true
      ? pass(id('email'), 'email provider on', { step: 'P3' })
      : fail(id('email'), 'the email provider is off: nobody can sign in', { step: 'P3' }),
    ext.google === true
      ? fail(
          id('google'),
          'the Google provider is on (owner decision: off until "Enable Google later")',
          { step: 'P3' },
        )
      : pass(id('google'), 'Google provider off', { step: 'P3' }),
    settings?.disable_signup === true
      ? fail(id('signup'), 'sign-ups are disabled', { step: 'P3' })
      : pass(id('signup'), 'sign-ups open', { step: 'P3' }),
    settings?.mailer_autoconfirm === false
      ? pass(id('email-confirmation'), 'email confirmation required', {
          gate: 'launch',
          step: 'L2',
        })
      : fail(id('email-confirmation'), 'email confirmation is OFF (mailer_autoconfirm: true)', {
          gate: 'launch',
          step: 'L2',
        }),
  ];
}

/**
 * GET https://api.supabase.com/v1/projects/{ref}/config/auth (personal access
 * token). Field names are the Management API's.
 */
export function evaluateAuthConfig(
  config,
  { origin = DEFAULTS.origin, pagesSubdomain = DEFAULTS.pagesSubdomain } = {},
) {
  const id = (s) => `supabase.config.${s}`;
  const out = [];
  const site = String(config.site_url ?? '').replace(/\/$/, '');
  out.push(
    site === origin
      ? pass(id('site-url'), site, { step: 'P3' })
      : fail(id('site-url'), `is ${JSON.stringify(config.site_url ?? '')}, expected ${origin}`, {
          step: 'P3',
        }),
  );
  const allow = String(config.uri_allow_list ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const callback = `${origin}/auth/callback/`;
  const previews = `https://*.${pagesSubdomain}/auth/callback/`;
  out.push(
    allow.includes(callback)
      ? pass(id('redirect.production'), callback, { step: 'P3' })
      : fail(id('redirect.production'), `${callback} is not in the Redirect URLs`, { step: 'P3' }),
  );
  out.push(
    allow.includes(previews)
      ? pass(id('redirect.previews'), previews, { gate: 'info', step: 'P3' })
      : warn(
          id('redirect.previews'),
          `${previews} is not in the Redirect URLs (preview sign-in breaks)`,
          { step: 'P3' },
        ),
  );
  const local = allow.filter((u) => /localhost|127\.0\.0\.1/.test(u));
  if (local.length)
    out.push(
      warn(
        id('redirect.localhost'),
        `production allows local redirects: ${local.join(', ')} (remove)`,
        { step: 'P3' },
      ),
    );
  out.push(
    config.external_google_enabled === true
      ? fail(id('google'), 'Google provider on (owner decision: off)', { step: 'P3' })
      : pass(id('google'), 'Google provider off', { step: 'P3' }),
  );
  out.push(
    config.disable_signup === true
      ? fail(id('signup'), 'sign-ups are disabled', { step: 'P3' })
      : pass(id('signup'), 'sign-ups open', { step: 'P3' }),
  );
  out.push(
    config.security_captcha_enabled === true
      ? fail(
          id('captcha'),
          'CAPTCHA is on but the app sends no captcha token: every sign-in and sign-up fails',
          { step: 'P3' },
        )
      : pass(id('captcha'), 'CAPTCHA off (the app has no CAPTCHA widget)', { step: 'P3' }),
  );
  const minLen = Number(config.password_min_length ?? 0);
  out.push(
    minLen === 8
      ? pass(id('password-length'), 'minimum 8, same as the sign-up form', {
          gate: 'info',
          step: 'P3',
        })
      : warn(
          id('password-length'),
          `minimum ${minLen || 'unset (6)'}; set 8 to match the form's RegisterSchema (more than 8 rejects passwords the form accepts)`,
          { step: 'P3' },
        ),
  );
  out.push(
    config.mailer_autoconfirm === false
      ? pass(id('email-confirmation'), 'email confirmation required', {
          gate: 'launch',
          step: 'L2',
        })
      : fail(id('email-confirmation'), 'email confirmation is OFF', { gate: 'launch', step: 'L2' }),
  );
  out.push(
    config.mailer_secure_email_change_enabled === false
      ? warn(
          id('secure-email-change'),
          'secure email change is off (both addresses should confirm)',
          { step: 'L2' },
        )
      : pass(id('secure-email-change'), 'secure email change on', { gate: 'info', step: 'L2' }),
  );
  const smtp = typeof config.smtp_host === 'string' && config.smtp_host.trim() !== '';
  out.push(
    smtp
      ? pass(
          id('smtp'),
          `custom SMTP host ${config.smtp_host}${config.smtp_admin_email ? `, sender ${config.smtp_admin_email}` : ''}`,
          { gate: 'launch', step: 'L1' },
        )
      : fail(
          id('smtp'),
          'no custom SMTP: the built-in sender is rate-limited to a few emails per hour and not for production',
          { gate: 'launch', step: 'L1' },
        ),
  );
  const emailRate = Number(config.rate_limit_email_sent ?? 0);
  if (smtp) {
    out.push(
      emailRate >= 30
        ? pass(id('rate-limit.email'), `${emailRate} emails/hour`, { gate: 'launch', step: 'L3' })
        : fail(
            id('rate-limit.email'),
            `${emailRate} emails/hour: too low for sign-ups plus resets (runbook L3 recommends 60)`,
            { gate: 'launch', step: 'L3' },
          ),
    );
  }
  if (config.external_anonymous_users_enabled === true)
    out.push(
      warn(id('anonymous'), 'anonymous sign-ins are on; the app never uses them (turn off)', {
        step: 'P3',
      }),
    );
  return out;
}

/** Is an IPv4/IPv6 address in one of Cloudflare's published ranges? */
export function isCloudflareIp(ip) {
  if (ip.includes(':')) return CF_V6_PREFIXES.some((p) => ip.toLowerCase().startsWith(p));
  const toInt = (a) => a.split('.').reduce((n, o) => (n << 8) + Number(o), 0) >>> 0;
  const n = toInt(ip);
  return CF_V4.some((cidr) => {
    const [base, bits] = cidr.split('/');
    const mask = bits === '0' ? 0 : (~0 << (32 - Number(bits))) >>> 0;
    return (n & mask) === (toInt(base) & mask);
  });
}

/** Is `<link rel="canonical" href="https://split.cybere.co/...">` in the page? */
export function canonicalHref(html) {
  for (const tag of String(html).match(/<link\b[^>]*>/gi) ?? []) {
    if (/\brel=["']?canonical["']?/i.test(tag))
      return /\bhref=["']([^"']+)["']/i.exec(tag)?.[1] ?? null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// I/O (every request goes through `get`, which only ever issues GET)
// ---------------------------------------------------------------------------

function makeGet(fetchImpl) {
  return async function get(url, { headers = {}, redirect = 'follow' } = {}) {
    return fetchImpl(url, {
      method: 'GET',
      headers: { 'user-agent': UA, ...headers },
      redirect,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  };
}

/** A / AAAA answers for `name`: DNS-over-HTTPS first (works behind proxies), then the system resolver. */
async function resolveAddresses(get, name, nodeResolve) {
  try {
    const answers = [];
    for (const type of ['A', 'AAAA']) {
      const res = await get(
        `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`,
        { headers: { accept: 'application/dns-json' } },
      );
      if (!res.ok) throw new Error(`DoH ${res.status}`);
      const body = await res.json();
      for (const a of body.Answer ?? []) if (a.type === 1 || a.type === 28) answers.push(a.data);
    }
    return answers;
  } catch {
    const answers = [];
    for (const fn of [nodeResolve.resolve4, nodeResolve.resolve6]) {
      try {
        answers.push(...(await fn(name)));
      } catch {
        /* NXDOMAIN / no record of this type */
      }
    }
    return answers;
  }
}

function defaultGhToken(env) {
  if (env.GH_TOKEN) return env.GH_TOKEN;
  if (env.GITHUB_TOKEN) return env.GITHUB_TOKEN;
  try {
    return (
      execFileSync('gh', ['auth', 'token'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim() || null
    );
  } catch {
    return null;
  }
}

/** A one-line reason for a failed request: the system error code when there is one (ENOTFOUND, ECONNREFUSED). */
function describeError(error) {
  if (error?.name === 'TimeoutError') return 'timed out';
  const cause = error?.cause;
  if (typeof cause?.code === 'string' && cause.code !== '') return cause.code;
  if (typeof cause?.message === 'string' && cause.message !== '')
    return `${error.message}: ${cause.message}`;
  return error?.message ?? String(error);
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

/**
 * Runs every check and returns the rows. `deps` is injectable for tests:
 * `fetch`, `env`, `ghToken()`, `dns` ({ resolve4, resolve6 }).
 */
export async function runPreflight(opts, deps = {}) {
  const env = deps.env ?? process.env;
  const get = makeGet(deps.fetch ?? globalThis.fetch);
  const dns = deps.dns ?? nodeDns;
  const token = (deps.ghToken ?? defaultGhToken)(env);
  const { phase, repo } = opts;
  const site =
    phase === 'post'
      ? DEFAULTS.origin
      : `https://${DEFAULTS.previewBranch}.${DEFAULTS.pagesSubdomain}`;
  const siteLabel = phase === 'post' ? 'production' : 'preview';
  const out = [];
  const safely = async (id, fn, o) => {
    try {
      await fn();
    } catch (error) {
      out.push(fail(id, describeError(error), o));
    }
  };

  // --- GitHub ---------------------------------------------------------------
  let supabaseUrl = env.PUBLIC_SUPABASE_URL || '';
  let supabaseKey = env.PUBLIC_SUPABASE_KEY || '';
  if (!token) {
    out.push(
      skip('github', 'no GitHub token (set GH_TOKEN or run `gh auth login`)', { step: 'P2' }),
    );
  } else {
    const gh = async (path) => {
      const res = await get(`https://api.github.com/repos/${repo}${path}`, {
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
        },
      });
      return {
        status: res.status,
        body: res.status === 204 ? null : await res.json().catch(() => null),
      };
    };
    const unreadable = (id, status, o) =>
      skip(id, `cannot read (HTTP ${status}; listing needs a token with admin on ${repo})`, o);

    await safely('github.repo', async () => {
      const { status, body } = await gh('');
      if (status !== 200) return out.push(fail('github.repo', `HTTP ${status} for ${repo}`));
      out.push(
        body.allow_merge_commit
          ? pass('github.repo.merge-commit', 'merge commits allowed', { step: 'C5' })
          : fail(
              'github.repo.merge-commit',
              'merge commits are disabled (Settings → General → Pull Requests)',
              { step: 'C5' },
            ),
      );
      out.push(
        body.private
          ? pass('github.repo.visibility', 'private', { gate: 'info' })
          : warn(
              'github.repo.visibility',
              'the repository is PUBLIC while JustSplit is closed source (owner decision, runbook O1)',
              { step: 'O1' },
            ),
      );
    });

    await safely('github.secrets', async () => {
      const { status, body } = await gh('/actions/secrets?per_page=100');
      if (status !== 200) return out.push(unreadable('github.secrets', status, { step: 'P2' }));
      out.push(...evaluateSecrets((body.secrets ?? []).map((s) => s.name)));
    });

    await safely('github.variables', async () => {
      const vars = [];
      for (let page = 1; page <= 5; page += 1) {
        const { status, body } = await gh(`/actions/variables?per_page=30&page=${page}`);
        if (status !== 200) return out.push(unreadable('github.variables', status, { step: 'P2' }));
        vars.push(...(body.variables ?? []));
        if ((body.variables ?? []).length < 30) break;
      }
      out.push(...evaluateVariables(vars));
      const byName = new Map(vars.map((v) => [v.name, v.value]));
      if (!supabaseUrl) supabaseUrl = byName.get('PUBLIC_SUPABASE_URL') ?? '';
      if (!supabaseKey) supabaseKey = byName.get('PUBLIC_SUPABASE_KEY') ?? '';
    });

    await safely('github.environments', async () => {
      const { status, body } = await gh('/environments');
      if (status !== 200)
        return out.push(unreadable('github.environments', status, { gate: 'info', step: 'P2' }));
      if ((body.environments ?? []).some((e) => e.name === 'github-pages'))
        out.push(
          warn(
            'github.environment.github-pages',
            'obsolete since ADR 0016: delete it and turn GitHub Pages off',
            { step: 'P2' },
          ),
        );
    });

    let mainSha = null;
    await safely('github.main', async () => {
      const { status, body } = await gh('/branches/main');
      if (status !== 200) return out.push(fail('github.main', `HTTP ${status} reading main`));
      mainSha = body.commit.sha;
    });

    await safely('github.tag', async () => {
      const { status, body } = await gh(`/git/ref/tags/${DEFAULTS.tag}`);
      if (status === 404) {
        return out.push(
          phase === 'post'
            ? fail('github.tag', `${DEFAULTS.tag} does not exist`, { step: 'C2' })
            : warn('github.tag', `${DEFAULTS.tag} not created yet (runbook step C2)`, {
                step: 'C2',
              }),
        );
      }
      if (status !== 200) return out.push(fail('github.tag', `HTTP ${status}`, { step: 'C2' }));
      let sha = body.object.sha;
      if (body.object.type === 'tag') sha = (await gh(`/git/tags/${sha}`)).body.object.sha; // annotated tag -> commit
      if (phase === 'pre') {
        out.push(
          mainSha && sha === mainSha
            ? pass('github.tag', `${DEFAULTS.tag} = main = ${sha.slice(0, 7)}`, { step: 'C2' })
            : fail(
                'github.tag',
                `${DEFAULTS.tag} is ${sha.slice(0, 7)} but main is ${mainSha?.slice(0, 7)} (main moved after tagging)`,
                { step: 'C2' },
              ),
        );
      } else {
        const cmp = await gh(`/compare/${sha}...main`);
        out.push(
          cmp.status === 200 && cmp.body.behind_by === 0
            ? pass('github.tag', `${DEFAULTS.tag} (${sha.slice(0, 7)}) is an ancestor of main`, {
                step: 'C2',
              })
            : fail('github.tag', `${DEFAULTS.tag} is not an ancestor of main`, { step: 'C2' }),
        );
      }
    });

    if (phase === 'pre') {
      await safely('github.ancestry', async () => {
        const { status, body } = await gh(`/compare/main...${DEFAULTS.previewBranch}`);
        if (status !== 200)
          return out.push(
            fail('github.ancestry', `HTTP ${status} comparing main...${DEFAULTS.previewBranch}`, {
              step: 'C1',
            }),
          );
        out.push(
          body.behind_by === 0
            ? pass(
                'github.ancestry',
                `main is an ancestor of ${DEFAULTS.previewBranch} (${body.ahead_by} commits ahead): the merge is conflict-free`,
                { step: 'C1' },
              )
            : fail(
                'github.ancestry',
                `main has ${body.behind_by} commit(s) ${DEFAULTS.previewBranch} lacks: merge main into ${DEFAULTS.previewBranch} first (runbook C1)`,
                { step: 'C1' },
              ),
        );
      });

      await safely('github.open-prs', async () => {
        const { status, body } = await gh('/pulls?state=open&base=main&per_page=100');
        if (status !== 200) return out.push(fail('github.open-prs', `HTTP ${status}`));
        const others = (body ?? []).filter((p) => p.head?.ref !== DEFAULTS.previewBranch);
        if (others.length)
          out.push(
            warn(
              'github.open-prs',
              `open PRs against main would move it: ${others.map((p) => `#${p.number}`).join(', ')} (close them, runbook C1)`,
              { step: 'C1' },
            ),
          );
        else
          out.push(
            pass('github.open-prs', 'no other open PR targets main', { gate: 'info', step: 'C1' }),
          );
      });
    }

    const ciRef = phase === 'post' ? 'main' : DEFAULTS.previewBranch;
    await safely('github.ci', async () => {
      const { status, body } = await gh(`/commits/${ciRef}/check-runs?per_page=100`);
      if (status !== 200)
        return out.push(fail('github.ci', `HTTP ${status} reading check runs of ${ciRef}`));
      const runs = body.check_runs ?? [];
      const latest = (name) =>
        runs
          .filter((r) => r.name === name)
          .sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)))[0];
      for (const name of [...REQUIRED_CHECKS, DEPLOY_CHECK]) {
        const run = latest(name);
        const id = `github.ci.${ciRef}.${name}`;
        if (!run) out.push(fail(id, `no "${name}" run on the tip of ${ciRef}`, { step: 'P1' }));
        else if (run.conclusion !== 'success')
          out.push(fail(id, `${run.status}/${run.conclusion ?? 'pending'}`, { step: 'P1' }));
        else if (name !== DEPLOY_CHECK) out.push(pass(id, 'success', { step: 'P1' }));
        else {
          const ann = await gh(`/check-runs/${run.id}/annotations`);
          const skipped = (ann.body ?? []).some((a) => /deploy skipped/i.test(a.message ?? ''));
          out.push(
            skipped
              ? fail(
                  id,
                  'green but SKIPPED: the Cloudflare secrets were not set when it ran (re-run after P2)',
                  { step: 'P4' },
                )
              : pass(id, 'deployed', { step: 'P4' }),
          );
        }
      }
    });

    await safely('github.main.protection', async () => {
      const { status, body } = await gh('/branches/main/protection');
      if (status === 404) return out.push(...evaluateProtection(null, phase));
      if (status !== 200)
        return out.push(unreadable('github.main.protection', status, { step: 'C3' }));
      out.push(...evaluateProtection(body, phase));
    });
  }

  // --- Cloudflare Pages (API; optional) ---------------------------------------
  if (env.CLOUDFLARE_API_TOKEN && env.CLOUDFLARE_ACCOUNT_ID) {
    const cf = async (path) => {
      const res = await get(
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/pages/projects/${DEFAULTS.project}${path}`,
        {
          headers: { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` },
        },
      );
      return { status: res.status, body: await res.json().catch(() => null) };
    };
    await safely('cloudflare.project', async () => {
      const { status, body } = await cf('');
      if (status === 404)
        return out.push(
          fail(
            'cloudflare.project',
            `the Pages project "${DEFAULTS.project}" does not exist (SETUP.md §4 B20a step 1)`,
            { step: 'P2' },
          ),
        );
      if (status !== 200 || !body?.success)
        return out.push(
          fail(
            'cloudflare.project',
            `HTTP ${status} (does the token have Account → Cloudflare Pages?)`,
            { step: 'P2' },
          ),
        );
      const p = body.result;
      out.push(
        p.production_branch === 'main'
          ? pass('cloudflare.project.production-branch', 'main', { step: 'P2' })
          : fail(
              'cloudflare.project.production-branch',
              `is ${JSON.stringify(p.production_branch)}, must be main`,
              { step: 'P2' },
            ),
      );
      out.push(
        p.subdomain === DEFAULTS.pagesSubdomain
          ? pass('cloudflare.project.subdomain', p.subdomain, { step: 'P2' })
          : fail(
              'cloudflare.project.subdomain',
              `is ${p.subdomain}: every *.${DEFAULTS.pagesSubdomain} URL in the docs, the Supabase allow-list and .lighthouserc.json is wrong`,
              { step: 'P2' },
            ),
      );
    });
    await safely('cloudflare.domain', async () => {
      const { status, body } = await cf('/domains');
      if (status !== 200 || !body?.success)
        return out.push(fail('cloudflare.domain', `HTTP ${status}`, { step: 'P2' }));
      const host = new URL(DEFAULTS.origin).host;
      const d = (body.result ?? []).find((x) => x.name === host);
      if (!d)
        out.push(
          fail('cloudflare.domain', `${host} is not a custom domain of the project (B20a step 2)`, {
            step: 'P2',
          }),
        );
      else
        out.push(
          d.status === 'active'
            ? pass('cloudflare.domain', `${host} active`, { step: 'P2' })
            : fail('cloudflare.domain', `${host} is ${d.status}`, { step: 'P2' }),
        );
    });
  } else {
    out.push(
      skip(
        'cloudflare.project',
        'CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID not set: project settings not read (the HTTP checks below still run)',
        { gate: 'info', step: 'P2' },
      ),
    );
  }

  // --- DNS and redirect --------------------------------------------------------
  for (const [host, step] of [
    [new URL(DEFAULTS.origin).host, 'P2'],
    [DEFAULTS.redirectHost, 'P2'],
  ]) {
    await safely(`dns.${host}`, async () => {
      const addrs = await resolveAddresses(get, host, dns);
      if (addrs.length === 0)
        return out.push(fail(`dns.${host}`, 'does not resolve (NXDOMAIN or no A/AAAA)', { step }));
      const foreign = addrs.filter((a) => !isCloudflareIp(a));
      out.push(
        foreign.length === 0
          ? pass(`dns.${host}`, `proxied by Cloudflare (${addrs.length} addresses)`, { step })
          : fail(`dns.${host}`, `not proxied by Cloudflare: ${foreign.join(', ')}`, { step }),
      );
    });
  }
  await safely(
    'http.redirect',
    async () => {
      const from = `https://${DEFAULTS.redirectHost}/expenses/list/?a=1`;
      const expected = `${DEFAULTS.origin}/expenses/list/?a=1`;
      const res = await get(from, { redirect: 'manual' });
      const loc = res.headers.get('location');
      out.push(
        res.status === 301 && loc === expected
          ? pass('http.redirect', `${DEFAULTS.redirectHost} → 301 ${expected}`, { step: 'P2' })
          : fail(
              'http.redirect',
              `got ${res.status} ${loc ?? '(no location)'}, expected 301 ${expected}`,
              { step: 'P2' },
            ),
      );
    },
    { step: 'P2' },
  );

  // --- The live site -------------------------------------------------------------
  await safely(
    `http.${siteLabel}`,
    async () => {
      const res = await get(`${site}/`);
      if (res.status !== 200)
        return out.push(
          fail(`http.${siteLabel}`, `${site}/ answered ${res.status}`, {
            step: phase === 'post' ? 'C6' : 'P4',
          }),
        );
      out.push(
        pass(`http.${siteLabel}`, `${site}/ answers 200`, { step: phase === 'post' ? 'C6' : 'P4' }),
      );
      out.push(
        ...evaluateSecurityHeaders(res.headers, {
          label: siteLabel,
          supabaseUrl: supabaseUrl || undefined,
          step: phase === 'post' ? 'C6' : 'P4',
        }),
      );
      const canonical = canonicalHref(await res.text());
      out.push(
        canonical?.startsWith(`${DEFAULTS.origin}/`)
          ? pass(`http.${siteLabel}.canonical`, canonical, { step: 'P4' })
          : fail(`http.${siteLabel}.canonical`, `canonical is ${canonical ?? 'missing'}`, {
              step: 'P4',
            }),
      );
    },
    { step: phase === 'post' ? 'C6' : 'P4' },
  );
  await safely(
    `http.${siteLabel}.404`,
    async () => {
      const res = await get(`${site}/expenses/abc`);
      out.push(
        res.status === 404
          ? pass(`http.${siteLabel}.404`, '/expenses/abc → 404 shell', { step: 'P4' })
          : fail(
              `http.${siteLabel}.404`,
              `/expenses/abc answered ${res.status}, expected the 404 shell`,
              { step: 'P4' },
            ),
      );
    },
    { step: phase === 'post' ? 'C6' : 'P4' },
  );
  if (phase === 'post') {
    await safely(
      'http.pages-dev',
      async () => {
        const res = await get(`https://${DEFAULTS.pagesSubdomain}/`);
        out.push(
          res.status === 200
            ? pass(
                'http.pages-dev',
                `https://${DEFAULTS.pagesSubdomain}/ answers 200 (production alias)`,
                { step: 'C6' },
              )
            : fail('http.pages-dev', `answered ${res.status}`, { step: 'C6' }),
        );
      },
      { step: 'C6' },
    );
  }

  // --- Supabase ------------------------------------------------------------------
  if (supabaseUrl && supabaseKey) {
    await safely('supabase.settings', async () => {
      const base = new URL(supabaseUrl).origin;
      const res = await get(`${base}/auth/v1/settings`, { headers: { apikey: supabaseKey } });
      if (res.status !== 200)
        return out.push(
          fail('supabase.settings', `HTTP ${res.status} from the project's auth settings`, {
            step: 'P3',
          }),
        );
      out.push(...evaluatePublicAuthSettings(await res.json()));
    });
  } else {
    out.push(
      skip(
        'supabase.settings',
        'no PUBLIC_SUPABASE_URL / PUBLIC_SUPABASE_KEY (env or repository variables)',
        { step: 'P3' },
      ),
    );
  }
  const ref =
    env.SUPABASE_PROJECT_REF ||
    (supabaseUrl
      ? /^([a-z0-9]{20})\.supabase\.co$/.exec(new URL(supabaseUrl).host)?.[1]
      : undefined);
  if (env.SUPABASE_ACCESS_TOKEN && ref) {
    await safely('supabase.config', async () => {
      const res = await get(`https://api.supabase.com/v1/projects/${ref}/config/auth`, {
        headers: { authorization: `Bearer ${env.SUPABASE_ACCESS_TOKEN}` },
      });
      if (res.status !== 200)
        return out.push(
          fail('supabase.config', `HTTP ${res.status} from the Management API`, { step: 'P3' }),
        );
      out.push(...evaluateAuthConfig(await res.json()));
    });
  } else {
    out.push(
      skip(
        'supabase.config',
        'SUPABASE_ACCESS_TOKEN not set (or no project ref): Site URL, redirects, SMTP and rate limits not read; check them by hand (runbook P3, L1–L3)',
        { step: 'P3' },
      ),
    );
  }

  return out;
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

/** Launch gates only block with --launch; otherwise a failing one shows as WARN. */
export function applyLaunchMode(results, launch) {
  return results.map((r) =>
    r.gate === 'launch' && r.status === 'FAIL' && !launch
      ? { ...r, status: 'WARN', detail: `launch gate: ${r.detail}` }
      : r,
  );
}

export function exitCode(results) {
  return results.some((r) => r.status === 'FAIL' && r.gate !== 'info') ? 1 : 0;
}

export function formatTable(results) {
  const rows = results.map((r) => [r.status, r.gate, r.id, r.step, r.detail]);
  const head = ['STATUS', 'GATE', 'CHECK', 'STEP', 'DETAIL'];
  const widths = head
    .slice(0, 4)
    .map((h, i) => Math.max(h.length, ...rows.map((row) => row[i].length)));
  const line = (cells) =>
    cells
      .map((c, i) => (i < 4 ? c.padEnd(widths[i]) : c))
      .join('  ')
      .trimEnd();
  const count = (s) => results.filter((r) => r.status === s).length;
  return [
    line(head),
    line(widths.map((w) => '-'.repeat(w)).concat('------')),
    ...rows.map(line),
    '',
    `${count('PASS')} pass, ${count('FAIL')} fail, ${count('WARN')} warn, ${count('SKIP')} skip — ${exitCode(results) === 0 ? 'no blocking failure' : 'BLOCKED: fix every FAIL (STEP names the runbook step in docs/runbooks/cutover.md)'}`,
  ].join('\n');
}

const HELP = `Usage: node scripts/cutover/preflight.mjs [--phase pre|post] [--launch] [--json] [--repo owner/name]
Read-only checks for the JustSplit cutover (docs/runbooks/cutover.md). See the header of this file for the
environment variables it reads. Exit 1 when a blocking check fails.`;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      console.log(HELP);
    } else {
      const results = applyLaunchMode(await runPreflight(opts), opts.launch);
      console.log(
        opts.json
          ? JSON.stringify({ phase: opts.phase, launch: opts.launch, results }, null, 2)
          : formatTable(results),
      );
      process.exitCode = exitCode(results);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
  }
}
