#!/usr/bin/env node
/**
 * Live end-to-end smoke (plan A7): a production build of the app, driven in a
 * real Chromium against `supabase start`, on every PR.
 *
 * Why it exists: the defects that made the app unusable (a missing
 * `QueryProvider`, NULL-column reads, a hydration mismatch) never showed up in
 * the mocked unit suites, and `check:a11y` runs signed OUT, so it never sees a
 * signed-in page state. This does what a human's manual run did.
 *
 * Like `check:a11y` (and `test:rls`), it is deliberately NOT part of `npm run
 * check`: it needs Docker, a running local stack and a browser. It has its own
 * CI step in the "RLS & contract (supabase start)" job, which already has the
 * stack (`npm run db:start && npm run db:migrate` first; see SETUP.md).
 *
 * What it does, in order:
 *  1. Reads the stack's keys from `supabase status` (never committed, no CI
 *     secret) and builds the site with them into a throwaway directory, so the
 *     `dist/` that `npm run check` built without Supabase is left alone.
 *     `LIVE_SMOKE_DIST=<dir>` reuses an existing build (local iteration only).
 *  2. Serves it with the shared static server, with the build's `_headers`
 *     (the production CSP: a violation is a console error that fails the run), Pages'
 *     canonical redirects and its 404.html fallback (the dynamic `/expenses/<id>`
 *     routes only exist through it).
 *  3. Seeds users and rows through the service role (scripts/lib/live-stack.mjs),
 *     and removes them again at the end; ids are per-run, so a run that died
 *     halfway can never collide with the next one.
 *  4. Signs in through the REAL `/auth/signin/` form as Ana, Beto and Cami, and
 *     walks the critical flows, asserting real database state through the
 *     service role wherever the UI could lie.
 *  5. Runs axe and a 375px overflow check on every signed-in page state, in
 *     light, dark and 375px. These contexts reuse Ana's real session through
 *     Playwright's storageState instead of signing in three more times (the
 *     sign-in path itself is exercised above).
 *  Throughout, any console.error, uncaught error or React hydration error
 *  fails the run (scripts/lib/console-policy.mjs: a one-entry allowlist).
 *
 * Screen-reader layers (plan B19d), on top of axe:
 *  - Announcements: every page records what its live regions announce
 *    (scripts/lib/live-announcements.mjs, injected with addInitScript). The flows
 *    assert the expected announcements ("saved" once, politely; the offline banner
 *    once), and any double announcement, same sentence from two regions or assertive
 *    non-error fails the run, naming the flow, the text and the regions.
 *  - Accessibility tree: every signed-in page state is also checked against the
 *    invariants of scripts/lib/aria-invariants.mjs over Chromium's accessibility tree
 *    (one main and one h1, named controls and dialogs, distinct navigation labels,
 *    nothing focused inside aria-hidden).
 *  Neither replaces a manual NVDA / VoiceOver / TalkBack pass (plan B18).
 */
import { createHash, randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { CONFIGS } from './lib/a11y-configs.mjs';
import { launchChromium } from './lib/browser.mjs';
import { startStaticServer } from './lib/static-server.mjs';
import { buildDist, cleanup, createAdmin, PASSWORD, readStack, seed } from './lib/live-stack.mjs';
import {
  ariaTreeViolations,
  axeViolations,
  bodyText,
  isolateExternalRequests,
  overflowOf,
  settle,
  waitForText,
  watchAnnouncements,
  watchConsole,
} from './lib/live-audit.mjs';
import {
  announcementsMatching,
  classifyAnnouncements,
  DOUBLE_ANNOUNCEMENT_WINDOW_MS,
} from './lib/live-announcements.mjs';

// F10b: invitation codes the smoke can write through the service role. A mirror of src/domain/inviteCode.ts
// (and of the RLS fixtures): the hash must equal public.invite_code_hash, which the UI flows below prove.
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const hashInviteCode = (code) =>
  createHash('sha256')
    .update(code.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1'))
    .digest('hex');
function newInviteCode() {
  const bits = [...randomBytes(10)].map((b) => b.toString(2).padStart(8, '0')).join('');
  let out = '';
  for (let i = 0; i < 80; i += 5) out += CROCKFORD[parseInt(bits.slice(i, i + 5), 2)];
  return out.replace(/(.{4})(?=.)/g, '$1-');
}

const BASE = (process.env.ASTRO_BASE || '/').replace(/\/$/, '');
const TIMEOUT = 15_000;

const failures = [];
const fail = (where, message) => failures.push(`${where}: ${message}`);
const log = (message) => console.log(`live-smoke ${message}`);
const seen = new Set();
const consoleSink = (kind, message, where) => {
  const key = `${kind}|${message}|${where}`;
  if (seen.has(key)) return;
  seen.add(key);
  fail(where, `${kind}: ${message.slice(0, 300)}`);
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Plan B19d: every live-region announcement of every page of every context, tagged with the context's label.
const announcements = [];
const reportedAnnouncements = new Set();
/** Fails the run for each double announcement or assertive non-error among `entries`, once per message. */
function reportAnnouncementProblems(where, entries) {
  for (const violation of classifyAnnouncements(entries)) {
    if (reportedAnnouncements.has(violation.message)) continue;
    reportedAnnouncements.add(violation.message);
    fail(where, `announcement: ${violation.message}`);
  }
}
/** What `who` (a context label) was told since `since` (a timestamp), by text. */
const heard = (who, since, pattern, filter) =>
  announcementsMatching(
    announcements.filter((entry) => entry.label === who && entry.at >= since),
    pattern,
    filter,
  );
/**
 * Waits for `pattern` to be announced to `who`, lets a late duplicate show up (the double-announcement
 * window), then insists on exactly one announcement of the right politeness. Hidden-region announcements
 * are named in the failure: that is a page speaking behind an open modal, i.e. to nobody.
 */
async function expectAnnouncedOnce(who, since, pattern, what, { politeness = 'polite' } = {}) {
  const end = Date.now() + 10_000;
  let found = heard(who, since, pattern);
  while (found.length === 0) {
    if (Date.now() > end) {
      const hidden = heard(who, since, pattern, { hidden: true });
      throw new Error(
        `${what}: ${pattern} was never announced to ${who}` +
          (hidden.length
            ? ` (${hidden.length} went into a region hidden from assistive technology: ${hidden[0].region})`
            : ''),
      );
    }
    await sleep(100);
    found = heard(who, since, pattern);
  }
  const settled = found[0].at + DOUBLE_ANNOUNCEMENT_WINDOW_MS + 300 - Date.now();
  if (settled > 0) await sleep(settled);
  found = heard(who, since, pattern);
  assert(
    found.length === 1,
    `${what}: ${pattern} was announced ${found.length} times to ${who} (${found.map((e) => `${e.politeness} ${e.region}`).join('; ')})`,
  );
  assert(
    found[0].politeness === politeness,
    `${what}: announced ${found[0].politeness}, expected ${politeness} (${found[0].region})`,
  );
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/** Polls `read` until `ok(value)`: the UI can report success a moment before a write is visible to the service role. */
async function eventually(what, read, ok, timeout = 10_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > end) throw new Error(`${what}: last saw ${JSON.stringify(value)}`);
    await sleep(250);
  }
}

/**
 * One flow. A failure is recorded (with where the page was) and the run continues with the next one.
 * Whatever the flow announced, in any of the contexts, is then held to the double-announcement rules.
 */
async function flow(name, page, run) {
  const t0 = Date.now();
  try {
    await run();
    log(`ok   ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  } catch (error) {
    let where = '';
    try {
      where = ` [at ${page.url()}: ${(await bodyText(page)).replace(/\s+/g, ' ').slice(0, 200)}]`;
    } catch {
      // the page is gone; the message alone will do
    }
    fail(`flow "${name}"`, `${String(error.message ?? error).split('\n')[0]}${where}`);
    log(`FAIL ${name}`);
  }
  reportAnnouncementProblems(
    `flow "${name}"`,
    announcements.filter((entry) => entry.at >= t0),
  );
}

async function main() {
  const stack = readStack();
  const admin = createAdmin(stack);
  const distDir = process.env.LIVE_SMOKE_DIST ?? buildDist(stack);
  const builtHere = !process.env.LIVE_SMOKE_DIST;
  log(`build ready (${builtHere ? 'built now' : 'LIVE_SMOKE_DIST'})`);

  const server = await startStaticServer({ dist: distDir, base: BASE, notFoundShell: true });
  const origin = `http://127.0.0.1:${server.address().port}${BASE}`;
  const url = (path) => `${origin}${path}`;

  const browser = await launchChromium();
  const created = [];
  const contexts = [];

  /** A context that follows the smoke's rules: no service worker, isolated network, console policy. */
  async function newContext(label, options = {}) {
    // en-US: date and number formats in assertions must not depend on the runner's locale.
    const context = await browser.newContext({
      locale: 'en-US',
      serviceWorkers: 'block',
      ...options,
    });
    context.setDefaultTimeout(TIMEOUT);
    context.setDefaultNavigationTimeout(30_000);
    await isolateExternalRequests(context);
    watchConsole(context, label, consoleSink);
    await watchAnnouncements(context, label, announcements);
    contexts.push(context);
    return context;
  }

  /** Real sign-in through /auth/signin/, exactly as a person does it. */
  async function signIn(user) {
    const context = await newContext(user.name);
    const page = await context.newPage();
    await page.goto(url('/auth/signin/'), { waitUntil: 'networkidle' });
    await page.locator('#login-email').fill(user.email);
    // The smoke builds with PUBLIC_AUTH_GOOGLE unset, so it covers the email-only default
    // (plan B20a): the form must not offer, or hint at, a disabled provider.
    assert(
      (await page.getByText(/google/i).count()) === 0,
      '/auth/signin/ shows Google while PUBLIC_AUTH_GOOGLE is unset',
    );
    await page.locator('#login-password').fill(PASSWORD);
    await page.getByRole('button', { name: /^sign in$/i }).click();
    await page.waitForURL((u) => !u.pathname.includes('/auth/'), { timeout: 20_000 });
    return { context, page };
  }

  try {
    const data = await seed(admin, created);
    const { ana, beto, cami } = data.users;
    log(`seeded run ${data.tag}`);

    const [A, B, C] = await Promise.all([signIn(ana), signIn(beto), signIn(cami)]);
    log('signed in as Ana, Beto and Cami through /auth/signin/');
    const a = A.page;
    const b = B.page;
    const c = C.page;

    const goto = async (page, path) => {
      await page.goto(url(path), { waitUntil: 'load' });
      await settle(page);
    };
    const idFrom = (page, prefix) => {
      const match = new RegExp(`^${BASE}${prefix}/([0-9a-f-]{36})/?$`).exec(
        new URL(page.url()).pathname,
      );
      assert(match, `expected a ${prefix}/<uuid> URL, got ${page.url()}`);
      return match[1];
    };
    const row = async (table, id) =>
      (await admin.from(table).select('*').eq('id', id).maybeSingle()).data;
    // The suggested-payments amount as one party reads it.
    const pendingAmount = async (page) => {
      const text = await page.locator('ul[aria-label="Suggested payments"] li').first().innerText();
      return /USD ([\d.]+)/.exec(text)?.[1];
    };

    // ── 1. Dashboard loads with real numbers ─────────────────────────────────
    await flow('dashboard shows the seeded numbers', a, async () => {
      await goto(a, '/');
      // B21h: the summary leads with the viewer's net balance and a Settle up link, then the total of the expenses they are in.
      await waitForText(
        a,
        /Financial summary\s+You owe \$30\.00\s+Settle up\s+\$140\.00\s+Total of expenses you are in\s+1\s+Person to settle up with/,
      );
      await waitForText(a, /Balance overview\s+You owe Beto Smoke \$30\.00/);
      await waitForText(a, /Seed groceries\s+Paid by Beto Smoke\s+\$100\.00/);
      await waitForText(a, /Seed fuel\s+Paid by Ana Smoke\s+\$40\.00/);
    });

    // ── 2. /settlements: partial payment, same pairwise balance for both, undo ─
    await flow('settlements: record a partial payment, both parties agree, undo', a, async () => {
      await goto(a, '/settlements');
      await waitForText(a, /You owe Beto Smoke\s+USD 30\.00/);

      const openRecord = () =>
        a.getByRole('button', { name: 'Record payment from you to Beto Smoke' }).click();
      const tOpen = Date.now();
      await openRecord();
      // By name, as before: toasts used to be role=dialog too (Base UI), so a bare getByRole('dialog') was ambiguous; since B19b they are role=status/alert, and the name still pins the right dialog.
      const dialog = a.getByRole('dialog', { name: 'Record payment' });
      // Escape from the currency combobox (popup closed) must still dismiss the dialog.
      await dialog.getByRole('combobox', { name: 'Payment currency' }).focus();
      await a.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await openRecord();
      await dialog.getByLabel('Amount').fill('10.00');
      // A dialog is announced by focus moving into it, not by a live region on top of that.
      assert(
        heard(ana.name, tOpen, /record payment|mark that you paid/i).length === 0,
        'opening the payment dialog was announced through a live region',
      );
      const tSave = Date.now();
      await dialog.getByRole('button', { name: 'Save payment' }).click();
      await dialog.waitFor({ state: 'hidden' });
      await waitForText(a, /You owe Beto Smoke\s+USD 20\.00/);
      await expectAnnouncedOnce(ana.name, tSave, /^Payment recorded$/, 'record payment');

      const payments = await eventually(
        'the settlement row',
        async () =>
          (
            await admin
              .from('settlements')
              .select('*')
              .eq('from_user_id', ana.id)
              .eq('to_user_id', beto.id)
          ).data,
        (rows) => rows.length === 1,
      );
      assert(
        Number(payments[0].amount) === 10 && payments[0].currency === 'USD',
        `wrong settlement ${JSON.stringify(payments[0])}`,
      );
      assert(
        payments[0].created_by === ana.id,
        'the payment must be attributed to the person who recorded it',
      );

      // The other party reads the SAME pairwise number (ADR 0014 s5).
      await goto(b, '/settlements');
      await waitForText(b, /Ana Smoke owes you\s+USD 20\.00/);
      const [fromAna, fromBeto] = [await pendingAmount(a), await pendingAmount(b)];
      assert(
        fromAna === '20.00' && fromBeto === '20.00',
        `parties disagree: Ana sees ${fromAna}, Beto sees ${fromBeto}`,
      );
      await b.getByRole('tab', { name: 'Balances' }).click();
      await waitForText(b, /Owe you[\s\S]*Ana Smoke[\s\S]*USD 20\.00/);

      // Undo (creator only) restores the ledger exactly.
      await a.getByRole('tab', { name: 'History' }).click();
      await waitForText(a, /Payment history[\s\S]*You → Beto Smoke[\s\S]*USD 10\.00/);
      await a
        .getByRole('button', { name: 'Undo payment from you to Beto Smoke, USD 10.00' })
        .click();
      const tUndo = Date.now();
      await a
        .getByRole('dialog', { name: 'Undo this payment?' })
        .getByRole('button', { name: 'Undo payment', exact: true })
        .click();
      await eventually(
        'the settlement to be gone',
        async () =>
          (
            await admin
              .from('settlements')
              .select('id')
              .eq('from_user_id', ana.id)
              .eq('to_user_id', beto.id)
          ).data,
        (rows) => rows.length === 0,
      );
      await a.getByRole('tab', { name: 'Pending' }).click();
      await waitForText(a, /You owe Beto Smoke\s+USD 30\.00/);
      await expectAnnouncedOnce(ana.name, tUndo, /^Payment undone$/, 'undo payment');
      await goto(b, '/settlements');
      await waitForText(b, /Ana Smoke owes you\s+USD 30\.00/);
    });

    // ── 3. Create an expense; see it in the list and in the detail view ──────
    await flow('expenses: create, list, detail', a, async () => {
      const tForm = Date.now();
      await goto(a, '/expenses/new');
      // A form that loads clean says nothing about validation: the splitter used to announce "Select at least
      // one participant." while the friends were still loading.
      await waitForText(a, /Split method/);
      await sleep(DOUBLE_ANNOUNCEMENT_WINDOW_MS);
      const early = heard(ana.name, tForm, /select at least one participant/i);
      assert(
        early.length === 0,
        `loading /expenses/new announced a validation message nobody caused: "${early[0]?.text}"`,
      );
      await a.locator('#expense-form-description').fill('Smoke lunch');
      await a.locator('#expense-form-amount').fill('60');
      await a.getByRole('checkbox', { name: 'Beto Smoke' }).check();
      const tSave = Date.now();
      await a.getByRole('button', { name: 'Save expense' }).click();
      await a.waitForURL((u) => /\/expenses\/[0-9a-f-]{36}\/?$/.test(u.pathname), {
        timeout: 20_000,
      });
      const id = idFrom(a, '/expenses');

      const saved = await eventually('the expense row', () => row('expenses', id), Boolean);
      assert(
        Number(saved.amount) === 60 && saved.currency === 'USD',
        `wrong expense ${JSON.stringify(saved)}`,
      );
      assert(
        saved.paid_by === ana.id && saved.created_by === ana.id,
        'the payer must be the signed-in user',
      );
      assert(
        saved.member_ids.includes(beto.id) && saved.member_ids.includes(ana.id),
        'both people must be on the expense',
      );
      assert(
        saved.splits.reduce((sum, split) => sum + Number(split.amount), 0) === 60,
        'the splits must add up to the amount',
      );
      await waitForText(a, /Smoke lunch[\s\S]*USD 60\.00[\s\S]*Split among \(2\)[\s\S]*USD 30\.00/);
      // The save toast is queued before the navigation and spoken by the next page: one polite "saved".
      await expectAnnouncedOnce(ana.name, tSave, /^Expense saved$/, 'save expense');

      await goto(a, '/expenses/list');
      await waitForText(a, /Smoke lunch\s+[\d/]+\s+USD 60\.00\s+Ana Smoke/);
      await a.getByRole('link', { name: /Smoke lunch/ }).click();
      await a.waitForURL((u) => u.pathname.includes(id));
      await settle(a);
      await waitForText(a, /Smoke lunch[\s\S]*Paid by\s+Ana Smoke/);
    });

    // ── 4. Create an event with a friend, then add an expense to it ──────────
    await flow('events: create with a friend, add an expense', a, async () => {
      await goto(a, '/events/new');
      await a.getByLabel('Event name').fill('Smoke weekend');
      await a.getByRole('checkbox', { name: 'Beto Smoke' }).check();
      const tEvent = Date.now();
      await a.getByRole('button', { name: 'Create event' }).click();
      await a.waitForURL((u) => /\/events\/[0-9a-f-]{36}\/?$/.test(u.pathname), {
        timeout: 20_000,
      });
      const eventId = idFrom(a, '/events');
      const event = await eventually('the event row', () => row('events', eventId), Boolean);
      assert(
        event.name === 'Smoke weekend' && event.created_by === ana.id,
        `wrong event ${JSON.stringify(event)}`,
      );
      assert(
        event.member_ids.includes(ana.id) && event.member_ids.includes(beto.id),
        'the friend must be a member',
      );
      assert(
        event.group_id === null && event.description === null && event.end_date === null,
        'optional columns stay NULL',
      );
      await waitForText(a, /Smoke weekend/);
      await expectAnnouncedOnce(ana.name, tEvent, /^Event created$/, 'create event');

      await settle(a);
      await a.getByRole('link', { name: 'Add expense' }).click();
      // With or without the trailing slash: the static server redirects `/x` to `/x/` like Cloudflare Pages.
      await a.waitForURL(
        (u) => /\/expenses\/new\/?$/.test(u.pathname) && u.search.includes(eventId),
      );
      await settle(a);
      await a.locator('#expense-form-description').fill('Smoke dinner');
      await a.locator('#expense-form-amount').fill('90');
      const tDinner = Date.now();
      await a.getByRole('button', { name: 'Save expense' }).click();
      await a.waitForURL((u) => /\/expenses\/[0-9a-f-]{36}\/?$/.test(u.pathname), {
        timeout: 20_000,
      });
      await expectAnnouncedOnce(
        ana.name,
        tDinner,
        /^Expense saved$/,
        'save an expense into an event',
      );
      const expense = await eventually(
        'the event expense row',
        () => row('expenses', idFrom(a, '/expenses')),
        Boolean,
      );
      assert(
        expense.event_id === eventId && Number(expense.amount) === 90,
        `the expense must belong to the event: ${JSON.stringify(expense)}`,
      );

      await goto(a, `/events/${eventId}`);
      await waitForText(a, /Smoke dinner[\s\S]*USD 90\.00/);
      await waitForText(a, /Total\s+USD 90\.00/);
    });

    // ── 5. Create a group ────────────────────────────────────────────────────
    await flow('groups: create', a, async () => {
      await goto(a, '/groups/new');
      await a.locator('#group-form-name').fill('Smoke group');
      await a.getByRole('checkbox', { name: 'Beto Smoke' }).check();
      const tGroup = Date.now();
      await a.getByRole('button', { name: 'Create group' }).click();
      await a.waitForURL((u) => /\/groups\/[0-9a-f-]{36}\/?$/.test(u.pathname), {
        timeout: 20_000,
      });
      const group = await eventually(
        'the group row',
        () => row('expense_groups', idFrom(a, '/groups')),
        Boolean,
      );
      assert(
        group.name === 'Smoke group' && group.created_by === ana.id,
        `wrong group ${JSON.stringify(group)}`,
      );
      assert(
        group.member_ids.includes(beto.id) &&
          group.admin_ids.length === 1 &&
          group.admin_ids[0] === ana.id,
        'creator is the only admin',
      );
      await waitForText(a, /Smoke group[\s\S]*Members \(2\)/);
      await expectAnnouncedOnce(ana.name, tGroup, /^Group created$/, 'create group');
    });

    // ── 6. Friend request: Ana sends, Cami accepts ───────────────────────────
    await flow('friends: send a request and accept it as the second user', a, async () => {
      await goto(a, '/friends');
      await a.locator('#add-friend-email').fill(cami.email);
      const tSend = Date.now();
      await a.getByRole('button', { name: 'Send request' }).click();
      const pending = await eventually(
        'the pending friendship',
        async () =>
          (await admin.from('friendships').select('*').contains('users', [ana.id, cami.id])).data,
        (rows) => rows.length === 1,
      );
      assert(
        pending[0].status === 'pending' && pending[0].requested_by === ana.id,
        `wrong friendship ${JSON.stringify(pending[0])}`,
      );
      await expectAnnouncedOnce(ana.name, tSend, /^Friend request sent$/, 'send a friend request');

      await goto(c, '/friends');
      await waitForText(c, /Friend requests\s+[A-Z]{2}\s+Ana Smoke/);
      const tAccept = Date.now();
      await c.getByRole('button', { name: 'Accept' }).click();
      await eventually(
        'the accepted friendship',
        async () =>
          (await admin.from('friendships').select('status').eq('id', pending[0].id).maybeSingle())
            .data?.status,
        (status) => status === 'accepted',
      );

      await expectAnnouncedOnce(
        cami.name,
        tAccept,
        /^Friend request accepted$/,
        'accept a friend request',
      );

      await goto(a, '/friends');
      await waitForText(a, /Friends \(\d\)[\s\S]*Cami Smoke/);
    });

    // ── 7. Profile: edit the name ────────────────────────────────────────────
    await flow('profile: edit the name', a, async () => {
      await goto(a, '/profile');
      await a.locator('#profile-display-name').fill('Ana Renamed');
      const tProfile = Date.now();
      await a.getByRole('button', { name: 'Save changes' }).click();
      // Before anything navigates away: the toast is immediate, and a reload right after the database shows the
      // new name could land before the page has said so.
      await expectAnnouncedOnce(ana.name, tProfile, /^Profile updated$/, 'save the profile');
      await eventually(
        'the renamed profile',
        async () =>
          (await admin.from('profiles').select('name').eq('id', ana.id).maybeSingle()).data?.name,
        (name) => name === 'Ana Renamed',
      );
      await goto(a, '/profile');
      assert(
        (await a.locator('#profile-display-name').inputValue()) === 'Ana Renamed',
        'the new name must survive a reload',
      );
    });

    // ── 8. Offline (plan B19c, ADR 0015): writes are blocked and explained, then come back ─
    // Playwright's `setOffline` flips `navigator.onLine` and fires the `offline` event, like DevTools. The page and
    // the service role are the two witnesses: the page says why, the database proves nothing was written. (Service
    // workers stay blocked in this smoke, which is fine here: this is about the controls, `check:offline` owns the shell.)
    const OFFLINE_SENTENCE = "You're offline. Changes can't be saved until you reconnect.";
    // A blocked control is aria-disabled (never a bare `disabled`) and described by the visible sentence.
    const assertBlocked = async (control, where) => {
      assert(
        (await control.getAttribute('aria-disabled')) === 'true',
        `${where}: not aria-disabled while offline`,
      );
      assert(
        (await control.getAttribute('disabled')) === null,
        `${where}: a bare disabled hides the reason from a screen reader`,
      );
      const describedBy = await control.getAttribute('aria-describedby');
      assert(describedBy, `${where}: not described by anything`);
      const description = await control.page().locator(`[id="${describedBy}"]`).textContent();
      assert(
        description?.trim() === OFFLINE_SENTENCE,
        `${where}: described by ${JSON.stringify(description)}`,
      );
    };
    const assertWritable = async (control, where) => {
      assert(
        (await control.getAttribute('aria-disabled')) === null,
        `${where}: still aria-disabled after reconnecting`,
      );
      assert(
        (await control.getAttribute('aria-describedby')) === null,
        `${where}: still described by the offline sentence after reconnecting`,
      );
    };
    // Plan B19d: going offline is announced ONCE per page, by the layout's banner (polite); the per-control
    // sentence is not a live region (ADR 0015), so N blocked controls never mean N announcements; and
    // reconnecting is announced once, symmetrically ("You're back online."), without repeating the outage.
    const OFFLINE_BANNER = /You're offline — using cached data/;
    const goOffline = async () => {
      const tOffline = Date.now();
      await A.context.setOffline(true);
      // The event reaches the page a moment later; the sentence is what a person sees.
      await a.getByText(OFFLINE_SENTENCE, { exact: true }).first().waitFor();
      await expectAnnouncedOnce(ana.name, tOffline, OFFLINE_BANNER, 'going offline');
      const sentence = heard(ana.name, tOffline, /Changes can't be saved/);
      assert(
        sentence.length <= 1,
        `the offline sentence was announced ${sentence.length} times (${sentence.map((e) => e.region).join('; ')}); once per page at most, never once per control`,
      );
    };
    const goOnline = async () => {
      const tOnline = Date.now();
      await A.context.setOffline(false);
      await a.getByText(OFFLINE_SENTENCE, { exact: true }).first().waitFor({ state: 'hidden' });
      await expectAnnouncedOnce(ana.name, tOnline, /^You're back online\.$/, 'reconnecting');
      const again = heard(ana.name, tOnline, /offline/i);
      assert(
        again.length === 0,
        `reconnecting announced the outage again (${again.map((e) => `"${e.text}" in ${e.region}`).join('; ')})`,
      );
    };

    await flow(
      'offline: a form is blocked with the sentence, keeps what was typed, and works again on reconnect',
      a,
      async () => {
        await goto(a, '/expenses/new');
        await a.locator('#expense-form-description').fill('Offline lunch');
        await a.locator('#expense-form-amount').fill('25');
        const save = a.getByRole('button', { name: 'Save expense' });
        await assertWritable(save, 'online Save expense');

        try {
          // Inside the try: a failure here must still put the network back for the flows after it.
          await goOffline();
          await assertBlocked(save, 'Save expense');
          // `force`: Playwright treats aria-disabled as "not enabled" and would wait; a person can still click it.
          await save.click({ force: true });
          await a.locator('#expense-form-description').press('Enter');
          await sleep(500);
          assert(
            new URL(a.url()).pathname.endsWith('/expenses/new/') ||
              new URL(a.url()).pathname.endsWith('/expenses/new'),
            `left the form: ${a.url()}`,
          );
          assert(
            (await a.locator('#expense-form-description').inputValue()) === 'Offline lunch',
            'the description was lost',
          );
          assert(
            (await a.locator('#expense-form-amount').inputValue()) === '25',
            'the amount was lost',
          );
          const rows = (
            await admin.from('expenses').select('id').eq('description', 'Offline lunch')
          ).data;
          assert(rows.length === 0, 'an expense was written while offline');
        } finally {
          await goOnline();
        }
        await assertWritable(save, 'Save expense after reconnecting');
      },
    );

    await flow(
      'offline: a dialog is blocked with the sentence, keeps what was typed, and works again on reconnect',
      a,
      async () => {
        await goto(a, '/settlements');
        await waitForText(a, /Suggested payments[\s\S]*Record payment/);
        const dialog = a.getByRole('dialog', { name: 'Record payment' });
        // The earlier flows moved the balance, so take the first suggestion whoever it is with.
        const trigger = a.getByRole('button', { name: /^Record payment from / }).first();
        await trigger.click();
        await dialog.getByLabel('Amount').fill('7.00');
        const save = dialog.getByRole('button', { name: 'Save payment' });

        try {
          await goOffline();
          await assertBlocked(save, 'Save payment');
          await save.click({ force: true });
          await sleep(500);
          assert(await dialog.isVisible(), 'the dialog closed');
          assert(
            (await dialog.getByLabel('Amount').inputValue()) === '7.00',
            'the typed amount was lost',
          );
          const rows = (
            await admin
              .from('settlements')
              .select('id')
              .eq('from_user_id', ana.id)
              .eq('to_user_id', beto.id)
              .eq('amount', 7)
          ).data;
          assert(rows.length === 0, 'a payment was written while offline');

          // Closed, the trigger itself is blocked too, and opens nothing.
          await dialog.getByRole('button', { name: 'Cancel' }).click();
          await dialog.waitFor({ state: 'hidden' });
          await assertBlocked(trigger, 'the Record payment trigger');
          await trigger.click({ force: true });
          await sleep(300);
          assert(!(await dialog.isVisible()), 'a blocked trigger opened the dialog');
        } finally {
          await goOnline();
        }
        await assertWritable(trigger, 'the Record payment trigger after reconnecting');
        await trigger.click();
        await dialog.waitFor();
        await assertWritable(
          dialog.getByRole('button', { name: 'Save payment' }),
          'Save payment after reconnecting',
        );
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await dialog.waitFor({ state: 'hidden' });
      },
    );

    // ── 10. Track F: an itemized expense, the share dialog and /insights (plan B21r) ─────────────
    // Self-contained flows, after the offline ones so the balances they read above are not moved under them.
    const cents = (value) => Math.round(Number(value) * 100);
    const usd = (value) =>
      `$${(value / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

    await flow(
      'expenses: "By item" saves splits that add up exactly to the amount',
      a,
      async () => {
        await goto(a, '/expenses/new');
        await waitForText(a, /Split method/);
        await a.locator('#expense-form-description').fill('Smoke receipt');
        // 40.01 shared by two cannot split evenly: the rounding remainder is what the sum check is about.
        await a.locator('#expense-form-amount').fill('60.01');
        await a.getByRole('checkbox', { name: 'Beto Smoke' }).check();
        await a.getByRole('radio', { name: 'By item' }).click();

        const group = (n) => a.getByRole('group', { name: new RegExp(`^Item ${n}`) });
        const ensurePressed = async (button) => {
          if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
        };
        await group(1).getByRole('textbox', { name: 'Name' }).fill('Pasta');
        await group(1).getByRole('textbox', { name: 'Price' }).fill('40.01');
        await ensurePressed(group(1).getByRole('button', { name: 'Everyone had Pasta' }));
        await a.getByRole('button', { name: 'Add item' }).click();
        await group(2).getByRole('textbox', { name: 'Name' }).fill('Wine');
        await group(2).getByRole('textbox', { name: 'Price' }).fill('20');
        // Every line starts with everyone on it: take them all off, then give the wine to Beto alone.
        const everyoneWine = group(2).getByRole('button', { name: 'Everyone had Wine' });
        if ((await everyoneWine.getAttribute('aria-pressed')) === 'true')
          await everyoneWine.click();
        await ensurePressed(group(2).getByRole('button', { name: `${beto.name} had Wine` }));
        await waitForText(a, /Subtotal\s+60\.01\s+Total\s+60\.01/);

        const tSave = Date.now();
        await a.getByRole('button', { name: 'Save expense' }).click();
        await a.waitForURL((u) => /\/expenses\/[0-9a-f-]{36}\/?$/.test(u.pathname), {
          timeout: 20_000,
        });
        const id = idFrom(a, '/expenses');
        const saved = await eventually(
          'the itemized expense row',
          () => row('expenses', id),
          Boolean,
        );
        assert(
          cents(saved.amount) === 6001 && saved.currency === 'USD',
          `wrong itemized expense ${JSON.stringify(saved)}`,
        );
        const splitCents = saved.splits.map((split) => split.amount * 100);
        assert(
          splitCents.every((value) => Math.abs(value - Math.round(value)) < 1e-6),
          `a split is not a whole number of cents: ${JSON.stringify(saved.splits)}`,
        );
        assert(
          splitCents.reduce((sum, value) => sum + Math.round(value), 0) === 6001,
          `the splits must add up exactly to the amount: ${JSON.stringify(saved.splits)}`,
        );
        const share = (userId) =>
          cents(saved.splits.find((split) => split.userId === userId)?.amount ?? 0);
        // Beto had half the pasta and all the wine: the larger share is his.
        assert(
          share(ana.id) > 0 && share(beto.id) > share(ana.id),
          `wrong shares ${JSON.stringify(saved.splits)}`,
        );
        await waitForText(a, /Smoke receipt[\s\S]*By item/);
        await expectAnnouncedOnce(ana.name, tSave, /^Expense saved$/, 'save an itemized expense');
      },
    );

    await flow(
      'settlements: the share summary dialog previews the message, silently',
      a,
      async () => {
        await goto(a, '/settlements');
        await waitForText(a, /Suggested payments/);
        await sleep(DOUBLE_ANNOUNCEMENT_WINDOW_MS);
        const tOpen = Date.now();
        await a.getByRole('button', { name: 'Share summary' }).click();
        const dialog = a.getByRole('dialog');
        await dialog.waitFor();
        const preview = dialog.getByRole('region', { name: 'Message preview' });
        const text = await preview.innerText();
        assert(/settling up \(as of /.test(text), `no heading line in the preview: ${text}`);
        assert(
          /Total spent: [\d,]+\.\d\d USD across \d+ expenses?/.test(text),
          `no total: ${text}`,
        );
        assert(/Suggested payments:|Everyone is settled up\./.test(text), `no payments: ${text}`);
        // The preview is what would be sent: it names people by their profile, never an id.
        assert(!/[0-9a-f]{8}-[0-9a-f]{4}-/.test(text), `an id leaked into the message: ${text}`);
        // Opening a dialog is announced by focus moving into it, not by a live region on top of it.
        await sleep(DOUBLE_ANNOUNCEMENT_WINDOW_MS);
        const spoken = heard(ana.name, tOpen, /./);
        assert(
          spoken.length === 0,
          `opening the share dialog was announced through a live region: "${spoken[0]?.text}"`,
        );
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await dialog.waitFor({ state: 'hidden' });
      },
    );

    await flow(
      "insights: the headline shows the viewer's share of what they are in",
      a,
      async () => {
        // Ana's share is her split of every USD expense that names her (settlements are not spending).
        const mine = (
          await admin
            .from('expenses')
            .select('splits,currency,member_ids')
            .contains('member_ids', [ana.id])
        ).data;
        assert(mine.length > 0, 'no expenses to measure');
        const expected = mine
          .filter((expense) => expense.currency === 'USD')
          .reduce(
            (sum, expense) =>
              sum + cents(expense.splits.find((split) => split.userId === ana.id)?.amount ?? 0),
            0,
          );
        await goto(a, '/insights');
        await waitForText(a, new RegExp(`My share: \\${usd(expected)}`));
      },
    );

    await flow(
      'activity: the derived feed lists what the viewer shares and narrows to payments',
      a,
      async () => {
        await goto(a, '/activity');
        // The itemized expense saved above: created by Ana, so it reads "You added ..." at its own decimals.
        await waitForText(a, /You added Smoke receipt · 60\.01 USD/);
        // Payments only: the radio is visually hidden, so click its label. The earlier settlement flows
        // undo or cancel their payments, so by now the scope may hold none: the filter must then show
        // its empty state, and either way no expense may remain listed.
        await a.locator('label', { hasText: 'Payments' }).click();
        await waitForText(a, /recorded a payment|Nothing matches these filters/);
        await eventually(
          'the Payments filter to drop the expenses',
          async () => (await a.locator('main').innerText()).includes('Smoke receipt'),
          (listed) => listed === false,
        );
      },
    );

    // ── 9. Invite-only beta (F10b, spec F10 §3, §6; ADR 0032) ────────────────
    // The sign-up gate is the database's (the Before User Created hook), so the whole chain is exercised: Ana
    // creates an invitation through /invites and captures the link it shows once, a fresh browser opens it and
    // sees the preview card, signs up, and confirms through the real email. supabase/config.toml requires
    // confirmation, as production does (ADR 0009), so GoTrue must be able to send the email: `db:start` keeps
    // Mailpit running (without it the sign-up is a 500). The smoke reads the confirmation email from Mailpit
    // and follows its link: the notice and no session, the stored name, the resend, Supabase's verify step, the
    // redirect to this build's /auth/callback/, the PKCE exchange, the profile created at the first session,
    // and, new here, the claim that makes the newcomer Ana's friend. Signing in BEFORE confirming is left to
    // auth-errors.test.ts, and so is a sign-up the hook rejects through the UI: the 403/400 either causes is a
    // console error here. The rejected API call is made with a plain fetch below instead.
    const newcomerContext = await newContext('Newcomer');
    const n = await newcomerContext.newPage();
    const visitorContext = await newContext('Visitor');
    const v = await visitorContext.newPage();
    await A.context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const MAIL_URL = process.env.LIVE_SMOKE_MAIL_URL ?? 'http://127.0.0.1:54324';
    /** Mailpit's messages to `address`, newest first, each with the confirmation link from its text body. */
    async function confirmationMails(address) {
      const found = await fetch(
        `${MAIL_URL}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`,
      );
      assert(
        found.ok,
        `Mailpit answered ${found.status} (is the mail catcher running? see db:start)`,
      );
      const { messages } = await found.json();
      return Promise.all(
        messages.map(async (m) => {
          const body = await (await fetch(`${MAIL_URL}/api/v1/message/${m.ID}`)).json();
          return {
            id: m.ID,
            link: /(https?:\/\/[^\s)]+\/auth\/v1\/verify[^\s)]*)/.exec(body.Text)?.[1],
          };
        }),
      );
    }

    // Invitations written through the service role with codes the smoke knows (the app only ever shows the
    // code once, to its creator). Ana's own rows give /invites a list with every status to scan; the owner's
    // (created_by null) are outside every quota. Ana's quota is raised so the audit below can create freely.
    const past = new Date(Date.now() - 3 * 86_400_000).toISOString();
    const seedInvite = async (over) => {
      const code = newInviteCode();
      const id = crypto.randomUUID();
      const { error } = await admin
        .from('app_invites')
        .insert({ id, code_hash: hashInviteCode(code), ...over });
      assert(!error, `seeding an invitation failed: ${error?.message}`);
      return { id, code };
    };
    await admin.from('invite_quotas').insert({ user_id: ana.id, quota: 20 });
    // The profile flow renamed Ana: the preview card names the inviter as her profile does now.
    const anaName = (await admin.from('profiles').select('name').eq('id', ana.id).single()).data
      .name;
    const previewable = await seedInvite({ created_by: ana.id, label: 'Preview (smoke)' });
    const cousin = await seedInvite({ created_by: ana.id, label: 'Cousin (smoke)' });
    await seedInvite({ created_by: ana.id, label: 'Auntie (smoke)', expires_at: past });
    await seedInvite({ created_by: ana.id, label: 'Old link (smoke)', revoked_at: past });
    const spent = {
      expired: await seedInvite({ created_by: null, expires_at: past }),
      usedUp: await seedInvite({ created_by: null, uses: 1 }),
      turnedOff: await seedInvite({ created_by: null, revoked_at: past }),
    };

    await flow(
      'invite-only: sign-up without an invitation shows the invite-only state',
      v,
      async () => {
        await v.goto(url('/auth/signup/'), { waitUntil: 'networkidle' });
        await waitForText(v, /JustSplit is invite-only for now/);
        const text = await bodyText(v);
        assert(
          /opening it to friends and family first/i.test(text),
          'the friends-and-family sentence',
        );
        assert(!/waitlist|waiting list/i.test(text), 'there is no waiting list');
        assert(
          (await v.locator('#signup-email').count()) === 0,
          'the account form shows without an invitation',
        );
        assert((await v.getByRole('heading', { level: 1 }).count()) === 1, 'exactly one h1');
        assert(
          (await v.locator('main').getByRole('link', { name: 'Sign in' }).count()) === 1,
          'a Sign in link on the page',
        );

        const input = v.getByLabel('Invitation code');
        assert(
          (await input.getAttribute('autocomplete')) === 'one-time-code',
          'one-time-code autofill',
        );
        assert(
          (await input.getAttribute('autocapitalize')) === 'characters',
          'characters keyboard',
        );
        assert(Boolean(await input.getAttribute('aria-describedby')), 'the format is described');

        // A code that does not exist, then each way a real one can fail, then a good one (typed in lower
        // case with spaces): the same answers the database gives the API.
        const typed = async (code) => {
          await input.fill('');
          await input.fill(code);
          await v.getByRole('button', { name: 'Continue' }).click();
        };
        await typed('zzzz zzzz zzzz zzzz');
        await waitForText(v, /This invitation isn't valid/);
        assert(
          (await v.locator('#signup-password').count()) === 0,
          'no form after an invalid code',
        );
        await typed(spent.expired.code.toLowerCase());
        await waitForText(v, /This invitation has expired\. Ask whoever sent it for a new one\./);
        await typed(spent.usedUp.code);
        await waitForText(v, /This invitation has already been used\./);
        await typed(spent.turnedOff.code);
        await waitForText(v, /This invitation was turned off\./);
        await typed(previewable.code.replaceAll('-', ' ').toLowerCase());
        await waitForText(v, new RegExp(`${anaName} invited you to JustSplit`));
        assert(
          (await v.locator('#signup-email').count()) === 1,
          'the form shows after a good code',
        );
      },
    );

    await flow(
      'invite-only: a direct sign-up request without a code is rejected by the database',
      v,
      async () => {
        const email = `nocode-${data.tag}@live-smoke.test`;
        const res = await fetch(`${stack.url}/auth/v1/signup`, {
          method: 'POST',
          headers: { apikey: stack.publicKey, 'content-type': 'application/json' },
          body: JSON.stringify({ email, password: PASSWORD }),
        });
        const body = await res.text();
        assert(res.status === 403, `expected 403, got ${res.status}: ${body}`);
        assert(body.includes('invite_required'), `expected invite_required, got ${body}`);
        const users = (await admin.auth.admin.listUsers({ perPage: 1000 })).data.users;
        assert(!users.some((u) => u.email === email), 'a user was created without an invitation');
      },
    );

    let invitation; // { id, code, link, email, userId }: carried from the sign-up flow to the checks after it
    await flow('invitations: Ana creates one, the newcomer joins through the link', n, async () => {
      // Ana: the form, the link shown once, the announcements, and what the database holds.
      await goto(a, '/invites');
      // The count is the server's: the owner override (20) shows, not a client-side 5.
      await waitForText(a, /\d+ of 20 invitations left/);
      const tCreate = Date.now();
      await a.getByLabel(/who is it for/i).fill('Newcomer (smoke)');
      await a.getByRole('button', { name: 'Create invitation' }).click();
      const region = a.getByRole('region', { name: 'Your invitation link' });
      await region.waitFor();
      await expectAnnouncedOnce(ana.name, tCreate, /^Invitation created$/, 'create an invitation');
      const link = (await region.locator('p', { hasText: '#invite=' }).first().innerText()).trim();
      assert(
        /\/auth\/signup\/#invite=[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/.test(link),
        `the shown link has the wrong shape: ${link}`,
      );
      const code = link.split('#invite=')[1];
      assert(
        await a.evaluate(
          () => document.activeElement?.closest('[aria-label="Your invitation link"]') !== null,
        ),
        'focus did not move to the link region',
      );
      assert(/It works once\./.test(await region.innerText()), 'the works-once sentence');
      const stored = await eventually(
        'the invitation row',
        async () =>
          (
            await admin
              .from('app_invites')
              .select('*')
              .eq('code_hash', hashInviteCode(code))
              .maybeSingle()
          ).data,
        Boolean,
      );
      assert(
        stored.created_by === ana.id && stored.label === 'Newcomer (smoke)' && stored.uses === 0,
        `the stored row is wrong: ${JSON.stringify(stored)}`,
      );
      assert(!JSON.stringify(stored).includes(code.replaceAll('-', '')), 'the code was stored');

      const tCopy = Date.now();
      await region.getByRole('button', { name: 'Copy link' }).click();
      await expectAnnouncedOnce(ana.name, tCopy, /^Link copied$/, 'copy the link');
      assert(
        (await a.evaluate(() => navigator.clipboard.readText())) === link,
        'the clipboard link',
      );

      // The link is gone for good once the page is left.
      await goto(a, '/invites');
      assert(
        !(await bodyText(a)).includes('#invite='),
        'the link is still on the page after a reload',
      );

      // The newcomer: the preview card first, the fragment gone from the address bar, the code kept in the tab.
      const tOpen = Date.now();
      await n.goto(link, { waitUntil: 'networkidle' });
      await waitForText(n, new RegExp(`${anaName} invited you to JustSplit`));
      assert(new URL(n.url()).hash === '', `the fragment is still in the URL: ${n.url()}`);
      assert(
        (await n.evaluate(() => sessionStorage.getItem('justsplit:invite-code'))) === code,
        'the code was not kept in sessionStorage',
      );
      const card = n.getByRole('region', { name: 'Invitation' });
      const cardText = await card.innerText();
      assert(
        cardText.includes(`You'll be connected with ${anaName} when you join.`),
        'the connected sentence',
      );
      assert(/valid until \d{1,2} \w+/i.test(cardText), 'the validity date');
      assert(!cardText.includes(code), 'the full code is printed on the card');
      await expectAnnouncedOnce('Newcomer', tOpen, /^Invitation accepted\./, 'the preview');

      const email = `newcomer-${data.tag}@live-smoke.test`;
      const tSubmit = Date.now();
      await n.locator('#signup-name').fill('Newcomer Smoke');
      await n.locator('#signup-email').fill(email);
      await n.locator('#signup-password').fill(PASSWORD);
      await n.getByRole('button', { name: /^create account$/i }).click();
      const notice = n.getByRole('status').filter({ hasText: /check your email/i });
      await notice.waitFor();
      assert((await notice.innerText()).includes(email), 'the notice names the address');
      assert(
        new URL(n.url()).pathname.startsWith(`${BASE}/auth/signup`),
        `sign-up navigated away without a session: ${n.url()}`,
      );
      await expectAnnouncedOnce('Newcomer', tSubmit, /check your email/i, 'sign-up notice');
      assert(
        (await n.evaluate(() => sessionStorage.getItem('justsplit:invite-code'))) === null,
        'the spent code is still stashed',
      );
      const user = await eventually(
        'the new account',
        async () =>
          (await admin.auth.admin.listUsers({ perPage: 1000 })).data.users.find(
            (u) => u.email === email,
          ),
        Boolean,
      );
      created.push(user.id);
      assert(!user.email_confirmed_at, 'the account is confirmed before the link was opened');
      assert(
        user.user_metadata?.display_name === 'Newcomer Smoke',
        `display_name not stored: ${JSON.stringify(user.user_metadata)}`,
      );
      const redemption = (
        await admin.from('app_invite_redemptions').select('*').eq('invite_id', stored.id)
      ).data;
      assert(
        redemption.length === 1 && redemption[0].email === email,
        `the redemption is wrong: ${JSON.stringify(redemption)}`,
      );
      assert(
        (await admin.from('app_invites').select('uses').eq('id', stored.id).single()).data.uses ===
          1,
        'the invitation was not consumed',
      );
      // Signed up but not confirmed: Ana's list says so, and does not name (or identify) the newcomer.
      await goto(a, '/invites');
      await waitForText(
        a,
        /Newcomer \(smoke\)[\s\S]*Used · waiting for them to confirm their email/,
      );
      assert(
        !(await bodyText(a)).includes(email),
        'the unconfirmed newcomer email is on the inviter page',
      );

      const first = await eventually(
        'the confirmation email',
        () => confirmationMails(email),
        (mails) => mails.length === 1,
      );
      assert(first[0].link, 'the confirmation email has a verify link');

      // Resend: a second email, announced once, politely, without the notice being read out again.
      const tResend = Date.now();
      await n.getByRole('button', { name: /resend the email/i }).click();
      await expectAnnouncedOnce('Newcomer', tResend, /^Sent again to /, 'resend');
      assert(
        heard('Newcomer', tResend, /check your email/i).length === 0,
        'the notice was read out again when the resend result appeared',
      );
      const both = await eventually(
        'the resent email',
        () => confirmationMails(email),
        (mails) => mails.length === 2,
      );
      const verify = both[0].link;
      assert(verify && verify !== first[0].link, 'the resent email carries a fresh verify link');

      // The link: Supabase verifies it and redirects to this build's /auth/callback/, which finishes the PKCE
      // exchange in the same browser (where the code verifier was stored), claims the invitation and lands signed in.
      const tConfirm = Date.now();
      await n.goto(verify);
      await n.waitForURL((u) => !u.pathname.includes('/auth/'), { timeout: 20_000 });
      await eventually(
        'the account confirmed',
        async () => (await admin.auth.admin.getUserById(user.id)).data.user?.email_confirmed_at,
        Boolean,
      );
      await eventually(
        'the profile created at the first session',
        async () =>
          (await admin.from('profiles').select('name').eq('id', user.id).maybeSingle()).data?.name,
        (name) => name === 'Newcomer Smoke',
      );

      // The database made them friends (spec F10 §4.3): accepted, requested by the inviter, once.
      const friendships = await eventually(
        'the friendship with the inviter',
        async () =>
          (await admin.from('friendships').select('*').contains('users', [ana.id, user.id])).data,
        (rows) => rows.length === 1,
      );
      assert(
        friendships[0].status === 'accepted' && friendships[0].requested_by === ana.id,
        `the friendship is wrong: ${JSON.stringify(friendships[0])}`,
      );
      assert(
        (
          await admin
            .from('app_invite_redemptions')
            .select('user_id')
            .eq('invite_id', stored.id)
            .single()
        ).data.user_id === user.id,
        'the redemption was not claimed',
      );

      // The first-join card: on the dashboard, with two real links, not announced, dismissible for good.
      const welcome = n.getByRole('region', { name: `You're connected with ${anaName}` });
      await welcome.waitFor();
      await settle(n);
      assert(
        (await welcome
          .getByRole('link', { name: `Create a group with ${anaName}` })
          .getAttribute('href')) === `${BASE}/groups/new?with=${ana.id}`,
        'the group link does not carry the inviter',
      );
      assert(
        (await welcome.getByRole('link', { name: 'Add an expense' }).count()) === 1,
        'the add-an-expense link',
      );
      assert(
        heard('Newcomer', tConfirm, /connected with/i).length === 0,
        'the first-join card was announced (it is part of the page, not an event)',
      );
      await welcome.getByRole('button', { name: 'Dismiss this message' }).click();
      await welcome.waitFor({ state: 'detached' });
      await n.reload({ waitUntil: 'load' });
      await settle(n);
      assert(
        (await n.getByRole('region', { name: `You're connected with ${anaName}` }).count()) === 0,
        'the dismissed card came back after a reload',
      );

      // "Create a group with Ana" pre-selects her (the form only offers accepted friends).
      await n.goto(url(`/groups/new?with=${ana.id}`), { waitUntil: 'load' });
      await settle(n);
      await waitForText(n, /Create group/);
      assert(
        (await n
          .getByRole('checkbox', { name: new RegExp(anaName) })
          .getAttribute('aria-checked')) === 'true',
        'Ana is not pre-selected in the group form',
      );

      invitation = { id: stored.id, code, link, email, userId: user.id };

      // Ana now sees it used, and the newcomer in her Friends.
      await goto(a, '/invites');
      await waitForText(
        a,
        new RegExp(`Newcomer \\(smoke\\)[\\s\\S]*Joined · you're now friends with Newcomer Smoke`),
      );
      assert(
        (await a.getByRole('link', { name: 'Newcomer Smoke' }).first().getAttribute('href')) ===
          `${BASE}/friends/${user.id}`,
        'the Joined row does not link to the friend',
      );
      await goto(a, '/friends');
      await waitForText(a, /Newcomer Smoke/);
    });

    await flow(
      'invitations: a spent link says so (the same link, a second visitor)',
      v,
      async () => {
        assert(invitation, 'the sign-up flow did not finish');
        await v.goto(invitation.link, { waitUntil: 'networkidle' });
        await waitForText(
          v,
          new RegExp(`This invitation has already been used\\. Ask ${anaName} for a new one\\.`),
        );
        assert(
          (await v.locator('#signup-email').count()) === 0,
          'the form shows for a spent invitation',
        );
        assert(
          (await v.getByLabel('Invitation code').count()) === 1,
          'the invite-only state follows',
        );
      },
    );

    await flow(
      'invitations: turn one off, announced once, and the database agrees',
      a,
      async () => {
        await goto(a, '/invites');
        await waitForText(a, /Cousin \(smoke\)/);
        await a.getByRole('button', { name: 'Turn off the invitation for Cousin (smoke)' }).click();
        await a.getByText(/stops working right away/).waitFor();
        const tOff = Date.now();
        await a
          .getByRole('button', { name: 'Yes, turn off the invitation for Cousin (smoke)' })
          .click();
        await expectAnnouncedOnce(
          ana.name,
          tOff,
          /^Invitation turned off$/,
          'turn off an invitation',
        );
        await eventually(
          'revoked_at',
          async () =>
            (await admin.from('app_invites').select('revoked_at').eq('id', cousin.id).single())
              .data,
          (row) => row.revoked_at !== null,
        );
        await waitForText(a, /Cousin \(smoke\)[\s\S]*Turned off/);
        // The preview now says so too.
        const preview = await admin.rpc('preview_app_invite', { p_code: cousin.code });
        assert(preview.data?.status === 'revoked', `preview said ${JSON.stringify(preview.data)}`);
      },
    );

    await flow(
      'offline: /invites blocks Create and Turn off with the sentence, keeps what was typed, lists from the cache',
      a,
      async () => {
        await goto(a, '/invites');
        await waitForText(a, /Preview \(smoke\)/);
        await a.getByLabel(/who is it for/i).fill('Offline friend');
        const create = a.getByRole('button', { name: 'Create invitation' });
        await assertWritable(create, 'online Create invitation');
        try {
          await goOffline();
          await assertBlocked(create, 'Create invitation');
          await assertBlocked(
            a.getByRole('button', { name: 'Turn off the invitation for Preview (smoke)' }),
            'Turn off',
          );
          await create.click({ force: true });
          await sleep(500);
          assert(
            (await a.getByLabel(/who is it for/i).inputValue()) === 'Offline friend',
            'the label was lost',
          );
          assert(
            (await a.getByText(/Preview \(smoke\)/).count()) > 0,
            'the list left the page offline',
          );
          const rows = (await admin.from('app_invites').select('id').eq('label', 'Offline friend'))
            .data;
          assert(rows.length === 0, 'an invitation was written while offline');
        } finally {
          await goOnline();
        }
        await assertWritable(create, 'Create invitation after reconnecting');
      },
    );

    // ── 9b. Group invite links (F2b, spec F2) ────────────────────────────────
    // Ana is the admin of a group of her own (so the groups the other flows count stay as they were) and has
    // group links for it. Someone signed out opens a link and sees the group, with no friendship promised;
    // they take "I have an account", sign in as Cami through the real form, come back to /join/ by `?next=`,
    // join, and land on the group, where the database agrees. A link turned off between the preview and the
    // click is one plain sentence, announced once; a second person (Beto) then joins directly.
    const lisbonId = crypto.randomUUID();
    const lisbonName = 'Lisbon (smoke)';
    const lisbonRow = await admin.from('expense_groups').insert({
      id: lisbonId,
      name: lisbonName,
      currency: 'USD',
      members: [
        {
          userId: ana.id,
          displayName: ana.name,
          role: 'admin',
          joinedAt: new Date().toISOString(),
        },
      ],
      member_ids: [ana.id],
      admin_ids: [ana.id],
      created_by: ana.id,
    });
    assert(!lisbonRow.error, `seeding the group failed: ${lisbonRow.error?.message}`);
    const groupLink = await seedInvite({
      created_by: ana.id,
      label: 'Lisbon link (smoke)',
      group_id: lisbonId,
      max_uses: 10,
    });
    const turnedOffLink = await seedInvite({
      created_by: ana.id,
      label: 'Lisbon link 2 (smoke)',
      group_id: lisbonId,
      max_uses: 10,
    });
    const joinerContext = await newContext('Joiner');
    const j = await joinerContext.newPage();
    const joinUrl = (code) => `/join/#invite=${code}`;
    const groupHeading = new RegExp(
      `${anaName} invited you to join ${lisbonName.replace(/[()]/g, '\\$&')}`,
    );

    try {
      await flow('group link: signed out sees the group and two ways forward', j, async () => {
        await j.goto(url(joinUrl(groupLink.code)), { waitUntil: 'networkidle' });
        await waitForText(j, groupHeading);
        assert(new URL(j.url()).hash === '', `the fragment is still in the URL: ${j.url()}`);
        assert(
          (await j.evaluate(() => sessionStorage.getItem('justsplit:invite-code'))) ===
            groupLink.code,
          'the code was not kept in sessionStorage',
        );
        assert((await j.locator('h1').count()) === 1, 'expected exactly one h1');
        const card = await j.getByRole('region', { name: 'Invitation' }).innerText();
        assert(/1 member/.test(card), `the member count is missing: ${card}`);
        assert(!/connected with/i.test(card), 'a group link promised a friendship');
        assert(!card.includes(groupLink.code), 'the full code is printed on the card');
        const signUpHref = await j
          .getByRole('link', { name: 'Create account to join' })
          .getAttribute('href');
        const signInHref = await j
          .getByRole('link', { name: 'I have an account' })
          .getAttribute('href');
        assert(signUpHref === `${BASE}/auth/signup/?next=/join/`, `sign-up link: ${signUpHref}`);
        assert(signInHref === `${BASE}/auth/signin/?next=/join/`, `sign-in link: ${signInHref}`);
        assert(
          (await j.getByRole('button', { name: /^Join/ }).count()) === 0,
          'a Join button is shown signed out',
        );
        for (const violation of await axeViolations(j)) fail('axe /join/ signed out', violation);
        for (const violation of await ariaTreeViolations(j))
          fail('a11y tree /join/ signed out', violation);
        await j.setViewportSize({ width: 375, height: 800 });
        const overflow = await overflowOf(j);
        if (overflow) fail('overflow /join/ signed out at 375px', overflow);
        await j.setViewportSize({ width: 1280, height: 800 });
      });

      await flow(
        'group link: sign in through ?next=/join/, join, land on the group',
        j,
        async () => {
          await j.getByRole('link', { name: 'I have an account' }).click();
          await j.waitForURL((u) => u.pathname.startsWith(`${BASE}/auth/signin`));
          await j.locator('#login-email').fill(cami.email);
          await j.locator('#login-password').fill(PASSWORD);
          await j.getByRole('button', { name: /^sign in$/i }).click();
          await j.waitForURL((u) => u.pathname.startsWith(`${BASE}/join`), { timeout: 20_000 });
          const joinButton = j.getByRole('button', { name: `Join ${lisbonName}` });
          await joinButton.waitFor();
          assert((await j.getByRole('link', { name: 'Not now' }).count()) === 1, 'no "Not now"');
          await settle(j);
          for (const violation of await axeViolations(j)) fail('axe /join/ signed in', violation);
          await joinButton.click();
          await j.waitForURL((u) => u.pathname.startsWith(`${BASE}/groups/${lisbonId}`), {
            timeout: 20_000,
          });
          const group = await eventually(
            'Cami in member_ids',
            () => row('expense_groups', lisbonId),
            (g) => g.member_ids.includes(cami.id),
          );
          assert(group.member_ids.includes(ana.id), 'Ana left her own group');
          await waitForText(j, new RegExp(lisbonName.replace(/[()]/g, '\\$&')));
          assert(
            (await j.evaluate(() => sessionStorage.getItem('justsplit:invite-code'))) === null,
            'the spent code is still stashed',
          );
        },
      );

      await flow('group link: turned off between the preview and the click', b, async () => {
        await goto(b, joinUrl(turnedOffLink.code));
        const joinButton = b.getByRole('button', { name: `Join ${lisbonName}` });
        await joinButton.waitFor();
        await admin
          .from('app_invites')
          .update({ revoked_at: new Date().toISOString() })
          .eq('id', turnedOffLink.id);
        const tClick = Date.now();
        await joinButton.click();
        await expectAnnouncedOnce(
          beto.name,
          tClick,
          /turned this link off|This link was turned off/,
          'a turned-off group link',
        );
        assert((await joinButton.count()) === 0, 'Join is still offered for a link that is off');
        assert(
          !(await row('expense_groups', lisbonId)).member_ids.includes(beto.id),
          'Beto joined through a link that was turned off',
        );
      });

      await flow(
        'group link: a signed-in person who is not a member joins directly',
        b,
        async () => {
          await goto(b, joinUrl(groupLink.code));
          await b.getByRole('button', { name: `Join ${lisbonName}` }).click();
          await b.waitForURL((u) => u.pathname.startsWith(`${BASE}/groups/${lisbonId}`), {
            timeout: 20_000,
          });
          await eventually(
            'Beto in member_ids',
            async () => (await row('expense_groups', lisbonId)).member_ids,
            (ids) => ids.includes(beto.id),
          );
        },
      );
    } finally {
      // The audit and the other flows count Ana's groups: leave exactly the seeded ones (the links cascade).
      await admin.from('expense_groups').delete().eq('id', lisbonId);
    }

    // ── 9c. Group link admin (F2c, spec F2 §3.1) ─────────────────────────────
    // Ana, the admin of a group of her own, makes a link from the group page with the defaults and reads it
    // from the read-only field. Cami, signed in and not a member, opens it and joins (the database agrees).
    // Ana's list then says "1 of 10 used"; she turns the link off and `revoked_at` is set. Each action is
    // announced once, and the dialog is open while "Link created" is announced.
    const portoId = crypto.randomUUID();
    const portoName = 'Porto (smoke)';
    const portoRow = await admin.from('expense_groups').insert({
      id: portoId,
      name: portoName,
      currency: 'USD',
      members: [
        {
          userId: ana.id,
          displayName: ana.name,
          role: 'admin',
          joinedAt: new Date().toISOString(),
        },
      ],
      member_ids: [ana.id],
      admin_ids: [ana.id],
      created_by: ana.id,
    });
    assert(!portoRow.error, `seeding the group failed: ${portoRow.error?.message}`);
    try {
      let madeLink = '';
      await flow('group admin: create a link from the group page', a, async () => {
        await goto(a, `/groups/${portoId}`);
        await waitForText(a, /Members \(1\)/);
        await waitForText(a, /No active links\./);
        await a.getByRole('button', { name: 'Invite with a link' }).click();
        const dialog = a.getByRole('dialog', { name: 'Invite with a link' });
        await dialog.waitFor();
        assert(
          await dialog.getByRole('radio', { name: '7 days' }).isChecked(),
          '7 days is not the default expiry',
        );
        assert(
          await dialog.getByRole('radio', { name: '10 times' }).isChecked(),
          '10 times is not the default use cap',
        );
        const tCreate = Date.now();
        await dialog.getByRole('button', { name: 'Create link' }).click();
        const field = dialog.getByRole('textbox', { name: 'Invite link' });
        await field.waitFor();
        madeLink = await field.inputValue();
        assert(/\/join\/#invite=[A-Z0-9-]+$/.test(madeLink), `the link looks wrong: ${madeLink}`);
        await waitForText(
          a,
          new RegExp(
            `Anyone with this link can join ${portoName.replace(/[()]/g, '\\$&')} until \\d+ \\w+`,
          ),
        );
        assert(
          await a.evaluate(
            () => document.activeElement?.closest('[aria-label="Your group link"]') !== null,
          ),
          'focus did not move to the created link',
        );
        await expectAnnouncedOnce(ana.name, tCreate, /Link created/, 'creating a group link');
        const rows = (await admin.from('app_invites').select('*').eq('group_id', portoId)).data;
        assert(rows?.length === 1, `expected one link row, found ${rows?.length}`);
        assert(rows[0].max_uses === 10 && rows[0].created_by === ana.id, 'the link row is wrong');
        await dialog.getByRole('button', { name: 'Done' }).click();
        await dialog.waitFor({ state: 'detached' });
      });

      await flow('group admin: a signed-in non-member joins through the link', c, async () => {
        assert(madeLink, 'there is no link to open (the previous flow failed)');
        await goto(c, joinUrl(new URL(madeLink).hash.replace('#invite=', '')));
        await c.getByRole('button', { name: `Join ${portoName}` }).click();
        await c.waitForURL((u) => u.pathname.startsWith(`${BASE}/groups/${portoId}`), {
          timeout: 20_000,
        });
        await eventually(
          'Cami in member_ids',
          async () => (await row('expense_groups', portoId)).member_ids,
          (ids) => ids.includes(cami.id),
        );
      });

      await flow('group admin: the list counts the use and Turn off ends the link', a, async () => {
        await goto(a, `/groups/${portoId}`);
        await waitForText(a, /Members \(2\)/);
        await waitForText(a, /Created by you[\s\S]*1 of 10 used · until/);
        const tOff = Date.now();
        await a.getByRole('button', { name: /^Turn off link created .* by you$/ }).click();
        await a.getByRole('button', { name: /^Yes, turn off link created .* by you$/ }).click();
        await expectAnnouncedOnce(ana.name, tOff, /Link turned off/, 'turning a group link off');
        await waitForText(a, /No active links\./);
        const links = (await admin.from('app_invites').select('revoked_at').eq('group_id', portoId))
          .data;
        assert(
          links?.length === 1 && links[0].revoked_at,
          `the link is not turned off: ${JSON.stringify(links)}`,
        );
      });
    } finally {
      // The audit and the other flows count the groups: leave exactly the seeded ones (the links cascade).
      await admin.from('expense_groups').delete().eq('id', portoId);
    }

    // A group link for the seeded group, for the signed-in audit below (Ana is already a member there).
    const auditLink = await seedInvite({
      created_by: ana.id,
      label: 'Casa link (smoke)',
      group_id: data.groupId,
      max_uses: 10,
    });

    // ── Signed-in axe + overflow, in light, dark and 375px ───────────────────
    // A payment on the ledger gives History a row (and an Undo button) to scan.
    await admin.from('settlements').insert({
      id: crypto.randomUUID(),
      from_user_id: ana.id,
      to_user_id: beto.id,
      amount: 5,
      currency: 'USD',
      date: new Date().toISOString().slice(0, 10),
      member_ids: [ana.id, beto.id],
      created_by: ana.id,
    });

    const openTab = (name) => async (page) => {
      await page.getByRole('tab', { name }).click();
    };
    const STATES = [
      { name: 'dashboard', path: '/', ready: /Balance overview/ },
      { name: 'expenses list', path: '/expenses/list', ready: /Seed groceries/ },
      { name: 'events list', path: '/events/list', ready: /Seed trip/ },
      { name: 'groups list', path: '/groups/list', ready: /Casa \(smoke\)/ },
      { name: 'friends', path: '/friends', ready: /Dani Smoke/ },
      { name: 'new expense', path: '/expenses/new', ready: /Split method/ },
      { name: 'new event', path: '/events/new', ready: /Participants/ },
      { name: 'new group', path: '/groups/new', ready: /Create group/ },
      { name: 'expense detail', path: `/expenses/${data.groceriesId}`, ready: /Split among/ },
      { name: 'expense edit', path: `/expenses/edit/${data.groceriesId}`, ready: /Save changes/ },
      { name: 'event detail', path: `/events/${data.eventId}`, ready: /Event timeline/ },
      { name: 'event edit', path: `/events/edit/${data.eventId}`, ready: /Save changes/ },
      { name: 'group detail', path: `/groups/${data.groupId}`, ready: /Members \(2\)/ },
      {
        // F2c: the admin's list (Ana is an admin of Casa; `auditLink` is its one active link).
        name: 'group detail: invite links',
        path: `/groups/${data.groupId}`,
        ready: /Members \(2\)/,
        after: /Invite links[\s\S]*Created by you[\s\S]*0 of 10 used · until/,
      },
      {
        name: 'group detail: invite link dialog open',
        path: `/groups/${data.groupId}`,
        ready: /Members \(2\)/,
        transition: true,
        prepare: async (page) => {
          await page.getByRole('button', { name: 'Invite with a link' }).click();
          const dialog = page.getByRole('dialog', { name: 'Invite with a link' });
          await dialog.getByRole('button', { name: 'Create link' }).click();
          await dialog.getByRole('region', { name: 'Your group link' }).waitFor();
          // As on /invites: the toast is not the state under audit, and its close button sits in a region
          // Base UI marks aria-hidden behind the open modal.
          const close = page.locator('button[aria-label="Dismiss notification"]');
          if ((await close.count()) > 0) {
            await close.first().dispatchEvent('click');
            await close.first().waitFor({ state: 'detached' });
          }
        },
        after: /Anyone with this link can join Casa \(smoke\) until/,
      },
      { name: 'friend detail', path: `/friends/${beto.id}`, ready: /Shared expenses/ },
      {
        name: 'settlements: Pending',
        path: '/settlements',
        ready: /Suggested payments[\s\S]*USD \d+\.\d\d\s*Record payment/,
      },
      {
        name: 'settlements: Balances',
        path: '/settlements',
        ready: /Suggested payments/,
        prepare: openTab('Balances'),
        after: /Balances[\s\S]*You owe/,
      },
      {
        name: 'settlements: History',
        path: '/settlements',
        ready: /Suggested payments/,
        prepare: openTab('History'),
        after: /Payment history[\s\S]*USD 5\.00/,
      },
      {
        name: 'settlements: record dialog open',
        path: '/settlements',
        ready: /Suggested payments[\s\S]*USD \d+\.\d\d\s*Record payment/,
        transition: true,
        prepare: async (page) => {
          await page
            .getByRole('button', { name: /^Record payment from / })
            .first()
            .click();
          await page.getByRole('dialog', { name: 'Record payment' }).waitFor();
        },
      },
      {
        name: 'settlements: event scope',
        path: `/settlements?event=${data.eventId}`,
        ready: /Suggested payments/,
      },
      { name: 'insights', path: '/insights', ready: /My share:/ },
      { name: 'activity', path: '/activity', ready: /You added Smoke receipt/ },
      {
        name: 'settlements: share dialog open',
        path: '/settlements',
        ready: /Suggested payments/,
        transition: true,
        prepare: async (page) => {
          await page.getByRole('button', { name: 'Share summary' }).click();
          await page.getByRole('dialog').waitFor();
        },
      },
      {
        name: 'sign-up: invite-only',
        path: '/auth/signup/',
        ready: /JustSplit is invite-only for now/,
      },
      {
        name: 'sign-up: with an invitation',
        path: `/auth/signup/#invite=${previewable.code}`,
        ready: new RegExp(`${anaName} invited you to JustSplit`),
      },
      {
        name: 'sign-up: invitation already used',
        path: `/auth/signup/#invite=${spent.usedUp.code}`,
        ready: /This invitation has already been used/,
      },
      {
        name: 'join: a group link, signed in',
        path: `/join/#invite=${auditLink.code}`,
        ready: new RegExp(`${anaName} invited you to join Casa`),
        after: /Join Casa \(smoke\)/,
      },
      {
        name: 'invites',
        path: '/invites',
        ready: /invitations left/,
        after: /Your invitations[\s\S]*Waiting · expires/,
      },
      {
        name: 'invites: link shown once',
        path: '/invites',
        ready: /invitations left/,
        prepare: async (page) => {
          await page.getByRole('button', { name: 'Create invitation' }).click();
          await page.getByRole('region', { name: 'Your invitation link' }).waitFor();
          // The "Invitation created" toast would be read by axe mid-fade (and its close button sits in a
          // region Base UI marks aria-hidden); the page state under audit is the link region, not the toast.
          const close = page.locator('button[aria-label="Dismiss notification"]');
          if ((await close.count()) > 0) {
            await close.first().dispatchEvent('click');
            await close.first().waitFor({ state: 'detached' });
          }
        },
        after: /Anyone with this link can join until/,
      },
      { name: 'profile', path: '/profile', ready: /Change password/ },
      { name: 'unknown expense id', path: '/expenses/nope', ready: /Page not found/ },
      {
        // The ticker's fallback state (the rates API is down or answers badly): its banner has its own colours.
        name: 'dashboard: exchange rates unavailable',
        path: '/',
        ready: /Some rates are approximate/,
        before: async (page) => {
          await page.route('https://open.er-api.com/**', (route) =>
            route.fulfill({
              contentType: 'application/json',
              body: JSON.stringify({ result: 'error' }),
            }),
          );
          await page.addInitScript(() => localStorage.removeItem('justsplit:rates'));
        },
      },
    ];

    const storageState = await A.context.storageState();
    const auditT0 = Date.now();
    await Promise.all(
      CONFIGS.map(async (config) => {
        const context = await newContext(`audit ${config.name}`, {
          ...config.contextOptions,
          storageState,
        });
        const page = await context.newPage();
        let clean = 0;
        for (const state of STATES) {
          const label = `${state.name} [${config.name}]`;
          const tState = Date.now();
          try {
            if (state.before) await state.before(page);
            await goto(page, state.path);
            await waitForText(page, state.ready);
            if (state.prepare) await state.prepare(page);
            if (state.after) await waitForText(page, state.after);
            const violations = await axeViolations(page, { transition: state.transition });
            for (const violation of violations) fail(`axe ${label}`, violation);
            // Plan B19d, layer 3: the structural invariants over Chromium's accessibility tree.
            const treeViolations = await ariaTreeViolations(page);
            for (const violation of treeViolations) fail(`a11y tree ${label}`, violation);
            const overflow = config.checkOverflow ? await overflowOf(page) : null;
            if (overflow) fail(`overflow ${label}`, overflow);
            // And what the page announced while it loaded and settled: no doubles, no assertive non-errors.
            reportAnnouncementProblems(
              `announcements ${label}`,
              announcements.filter(
                (entry) => entry.label === `audit ${config.name}` && entry.at >= tState,
              ),
            );
            if (violations.length === 0 && treeViolations.length === 0 && !overflow) clean++;
          } catch (error) {
            fail(`audit ${label}`, String(error.message ?? error).split('\n')[0]);
          }
        }
        log(`audit ${config.name}: ${clean}/${STATES.length} page states clean`);
      }),
    );
    log(`audit took ${((Date.now() - auditT0) / 1000).toFixed(0)}s`);
    // Anything announced outside a flow or a page state (the sign-ins) gets the same rules.
    reportAnnouncementProblems('announcements (whole run)', announcements);
    const hiddenOnes = announcements.filter((entry) => entry.hidden);
    log(
      `${announcements.length} announcements recorded, ${hiddenOnes.length} into regions hidden from assistive technology`,
    );
    if (process.env.LIVE_SMOKE_VERBOSE) {
      for (const entry of announcements)
        log(
          `  ${entry.label} ${entry.politeness}${entry.hidden ? ' HIDDEN' : ''} ${entry.region}: ${entry.text.slice(0, 80)}`,
        );
    }
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
    await browser.close();
    server.close();
    await cleanup(admin, created).catch((error) => fail('cleanup', String(error.message ?? error)));
    if (builtHere) rmSync(distDir, { recursive: true, force: true });
  }
}

const started = Date.now();
main()
  .catch((error) => fail('live smoke crashed', String(error?.stack ?? error)))
  .finally(() => {
    const seconds = ((Date.now() - started) / 1000).toFixed(0);
    if (failures.length > 0) {
      console.error(`test:live failed after ${seconds}s:\n  - ${failures.join('\n  - ')}`);
      process.exit(1);
    }
    console.log(`test:live ok in ${seconds}s`);
  });
