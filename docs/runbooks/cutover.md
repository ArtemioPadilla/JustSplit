# Runbook — cutover `inceptor` → `main` (plan B20)

|           |                                                                                                                                                                                                                                                                  |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Decision  | [ADR 0009](../decisions/0009-cutover-and-firebase-retirement.md) (cutover, Firebase, `main` protection, rollback), [ADR 0016](../decisions/0016-cloudflare-pages-at-split-cybere-co.md) (Cloudflare Pages, headers, deploy gate)                                 |
| Preflight | `node scripts/cutover/preflight.mjs` (before), `--phase post` (after), `--launch` (launch gates block)                                                                                                                                                           |
| Companion | [`firebase-retirement.md`](./firebase-retirement.md), [`staging.md`](./staging.md), SETUP.md §4 "B20a"                                                                                                                                                           |
| Who       | **Owner** (O): anything needing repository admin or a dashboard (GitHub settings, Cloudflare, Supabase, Google Cloud). **Agent** (A): a Claude Code session that can push branches and call `gh api` (REST); it has no admin rights and never merges into `main` |
| Time      | Prerequisites (§2) on any day before; the cutover itself (§3) is under an hour, most of it waiting for CI                                                                                                                                                        |

Every step ends with a **check**. The preflight's `STEP` column names the step below that fixes a failing row.

## 1. State on 2026-11-29 (what the preflight found)

Run before writing this runbook (agent token, so secrets and variables were unreadable):

| Finding                                                                                                                                               | Consequence                                                                                                                           | Step       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| The latest `inceptor` CI run's `Deploy / Cloudflare Pages` job is green **but skipped**: "Cloudflare credentials not set yet: preview deploy skipped" | **The `inceptor` preview has never been deployed.** B18 (audit on the preview) and the first real run on Cloudflare have not happened | P2, P4, P5 |
| `split.cybere.co`, `justsplit.cybere.co` and `inceptor.justsplit.pages.dev` are NXDOMAIN                                                              | SETUP §4 B20a steps 1, 2 and 9 are not done (no project / custom domain / redirect placeholder)                                       | P2         |
| `main` and `inceptor` are not protected                                                                                                               | A3b / B2b protection was never applied                                                                                                | C3         |
| `main` is an ancestor of `inceptor` (34 ahead, 0 behind), merge-base `0b7fe92`                                                                        | The cutover merge is conflict-free                                                                                                    | C1         |
| Open PRs against `main`: #1 (`feat/nx-refactor`), #50 and #57 (Dependabot)                                                                            | Merging any of them moves `main` off the ancestor line                                                                                | C1         |
| No `next-final` tag                                                                                                                                   | Expected; created at C2                                                                                                               | C2         |
| Merge commits allowed; repository **public**                                                                                                          | Decision 1 of ADR 0009 is possible; visibility is the owner's call                                                                    | C5, O1     |
| `firebase.json`, `.firebaserc`, `firestore.indexes.json`, `apphosting*.yaml`, `docs/development/firebase-deployment.md` still on `inceptor`           | Deleted in the cleanup PR                                                                                                             | P6         |
| Sign-up does not handle email confirmation (ADR 0009 decision 7)                                                                                      | Confirmation cannot be turned on until the app is fixed                                                                               | L0         |

## 2. Prerequisites (any day before the cutover)

Order matters where a step says so; otherwise they can run in parallel.

### P0 [A] The in-flight audit fixes are merged

The B21a–B21l audit packages that touch `src/`, `db/` and `package.json` are merged into `inceptor`. Nothing in
this runbook changes application code. **Done 2026-11-29:** they were squash-merged as #72 (`180bc67`), with
ADRs 0017–0022 and migration `20260928000018_db_integrity`, which P3 must apply (see P1).
**Check:** no open PR into `inceptor` changes `src/`, `db/` or `package.json` for the launch, except the cleanup
PR (P6). Track F drafts (specs, proposed ADRs, pure domain modules) may stay open: they are post-cutover work and
nothing in the cutover depends on them, but none is merged during C0–C8:
`gh api "repos/ArtemioPadilla/JustSplit/pulls?state=open&base=inceptor" --jq '.[] | "\(.number) \(.head.ref)"'`.

### P1 [A] `inceptor` is green

**Check:** the preflight rows `github.ci.inceptor.Build & Check` and `…RLS & contract (supabase start)` are PASS.
B21a added `db/migrations/20260928000018_db_integrity.sql`: if P3 already ran before #72 merged, run its
`db-migrate` again (and `db:audit`) so the hosted project has it.

### P2 [O] Cloudflare, GitHub secrets and variables, DNS (SETUP.md §4 "B20a")

Do SETUP §4 B20a **steps 1–5 and 9**, in order. Summary and what to verify at each:

1. **Pages project** `justsplit`, production branch `main`:
   `CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… npx wrangler pages project create justsplit --production-branch=main`.
   **Verify the project's subdomain is `justsplit.pages.dev`.** Pages subdomains are global: if the name is
   taken, Cloudflare assigns something like `justsplit-4xy.pages.dev`, and every `*.justsplit.pages.dev` URL
   (Supabase redirect allow-list, `.lighthouserc.json`, `staging.md`, this runbook) would be wrong. Stop and
   decide a new name before continuing if so.
2. **Custom domain** `split.cybere.co` on the project (Workers & Pages → `justsplit` → Custom domains). The zone is
   on Cloudflare, so the record and certificate are automatic. In the `cybere.co` zone keep **Rocket Loader,
   Email Address Obfuscation and automatic Web Analytics injection off** (they rewrite inline scripts and break
   the CSP hashes); SSL/TLS → Edge Certificates → **Always Use HTTPS on**.
3. **API token**: custom token, **Account → Cloudflare Pages → Edit**, this account only.
4. **GitHub → Settings → Secrets and variables → Actions**: secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`
   (and `SUPABASE_DB_URL` if it is not there yet); variables `PUBLIC_SUPABASE_URL`, `PUBLIC_SUPABASE_KEY`.
   `PUBLIC_AUTH_GOOGLE` stays **unset**.
5. **Delete** the `ASTRO_BASE` variable and the `github-pages` environment if they exist; GitHub Pages off.
6. (B20a step 9) **`justsplit.cybere.co`**: proxied `AAAA justsplit 100::` placeholder + Redirect Rule
   `(http.host eq "justsplit.cybere.co")` → dynamic `concat("https://split.cybere.co", http.request.uri.path)`,
   301, preserve query string.

**Check:** with the token in the environment, the preflight rows `github.secret.*`, `github.variable.*`,
`cloudflare.project.*`, `cloudflare.domain`, `dns.split.cybere.co`, `dns.justsplit.cybere.co`, `http.redirect`
are PASS. `split.cybere.co` resolves but serves nothing useful until C6: that is expected.

### P3 [O] Supabase production settings needed for the cutover, and migrations

Supabase dashboard → project `justsplit`:

| Where                                | Setting                 | Value                                                                                                                                                                                                               |
| ------------------------------------ | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authentication → URL Configuration   | Site URL                | `https://split.cybere.co`                                                                                                                                                                                           |
|                                      | Redirect URLs           | `https://split.cybere.co/auth/callback/` and `https://*.justsplit.pages.dev/auth/callback/`. **Nothing else**: remove any `localhost` / `127.0.0.1` entry (they belong to `supabase/config.toml`, never production) |
| Authentication → Sign In / Providers | Email                   | **on**; "Allow new users to sign up" on                                                                                                                                                                             |
|                                      | Google                  | **off** (owner decision; SETUP "Enable Google later")                                                                                                                                                               |
|                                      | Anonymous sign-ins      | off (the app never uses them)                                                                                                                                                                                       |
|                                      | Minimum password length | **8** (the sign-up form's `RegisterSchema`; more than 8 would reject passwords the form accepts)                                                                                                                    |
| Authentication → Attack Protection   | CAPTCHA                 | **off**: the app sends no captcha token, so turning it on breaks every sign-in and sign-up                                                                                                                          |
|                                      | Secure email change     | on                                                                                                                                                                                                                  |

Then apply the migrations if any are new since the last run (SETUP B20a step 7):
`gh workflow run db-migrate.yml --ref inceptor -f command=migrate`, then `npm run -s db:audit -- "$SUPABASE_DB_URL"`
must print no difference. The merge push in C5 runs `db-migrate.yml` on `main` again (it touches
`db/migrations/**`): with everything applied it is a no-op, which is why this must happen first.

**Check:** `supabase.settings.*` PASS (needs only the publishable key); with a personal access token
(`SUPABASE_ACCESS_TOKEN`, Supabase → Account → Access Tokens; **revoke it after the run**) the
`supabase.config.*` rows for Site URL, redirects, Google, sign-up, CAPTCHA and password length are PASS.

### P4 [A] The preview is really deployed

P2 must be done first. The next push to `inceptor` deploys it; the cleanup PR's merge (P6) is that push. To
redeploy without a change the owner opens Actions → CI → the latest `inceptor` run → **Re-run all jobs**.
**Check:** `github.ci.inceptor.Deploy / Cloudflare Pages` is PASS ("deployed", not "SKIPPED"), and
`http.preview`, `headers.preview.*`, `http.preview.canonical`, `http.preview.404` are PASS. By hand:

```sh
curl -sI https://inceptor.justsplit.pages.dev/ | grep -i -E '^HTTP|content-security-policy|strict-transport|x-robots-tag'
curl -sI https://inceptor.justsplit.pages.dev/expenses/abc | head -1     # HTTP/2 404 (the app shell)
```

### P5 [O] B18 on the preview

The feature-parity audit (plan B18) walks the preview with the dedicated test account. It could not have been
done before P4 because the preview never existed. Gaps become issues; the plan says they **block the cutover**.
The manual screen-reader pass (B18's third item) is a **launch** gate (L4), not a cutover gate.
**Check:** B18's first, second and fourth items ticked in the plan; `npm run perf` run (SEO may fail on the
preview for `X-Robots-Tag: noindex`; it is re-read on production in B21).

### P6 [A] Cleanup PR into `inceptor`

Branch `phase-4/issue-B20-cutover-cleanup` from `inceptor`, PR into `inceptor`. Contents (no application code):

- delete `firebase.json`, `.firebaserc`, `firestore.indexes.json`, `apphosting.yaml`, `apphosting.emulator.yaml`,
  `docs/development/firebase-deployment.md`;
- remove the last Next/Firebase references from docs that describe the present (`README.md`, `docs/INDEX.md`,
  `ROADMAP.md`; ADRs and the plan keep their history);
- `CLAUDE.md`: the stack table and "Active migration" now say `main` is the Astro tree; Track B PRs target `main`
  after the cutover; `next.config.js` is gone;
- `SETUP.md` §3: protection applies to `main`; §4: the B20 rows point here;
- `CHANGELOG.md`: a `v0.5 - Cutover` section (Astro tree on `main`, Cloudflare Pages at `split.cybere.co`,
  Firebase deleted);
- leave ADR 0009's "Executed" line empty (filled in C8).

**Check:** `npm run check` green locally and in CI; merged into `inceptor`; that push deploys the preview (P4).

### P7 [O] Firebase retirement

[`firebase-retirement.md`](./firebase-retirement.md). Independent of everything else; any time before C5.
**Check:** its final check list.

### P8 [O + A] Preflight green

The owner runs, from a clone of `inceptor`:

```sh
export CLOUDFLARE_API_TOKEN=…  CLOUDFLARE_ACCOUNT_ID=…  SUPABASE_ACCESS_TOKEN=…   # optional but recommended
node scripts/cutover/preflight.mjs          # gh's own login is used for GitHub (needs admin to list secrets)
```

**Check:** exit code 0: no `FAIL` row with gate `cutover`. `WARN` rows for `next-final`, `main` protection and
open PRs against `main` are expected here (C1–C3 fix them). Launch rows (gate `launch`) show as `WARN` unless
`--launch`.

### Launch gates (before inviting anyone)

The cutover makes `https://split.cybere.co` publicly reachable. **Recommended: finish L0–L3 before C1**, so the
public URL never runs without confirmation. If the owner cuts over first, nobody is invited until
`node scripts/cutover/preflight.mjs --phase post --launch` exits 0.

| Step   | Who        | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **L0** | A (app PR) | Make sign-up work with email confirmation (ADR 0009 decision 7): plan **B21q** (the "Check your email" notice, `emailRedirectTo` to `/auth/callback/`, "Confirm your email first" on sign-in, confirmation on in the local stack, a live-smoke flow). Done when B21q is merged and green                                                                                                                                                                                                                           |
| **L1** | O          | **Custom SMTP** (Authentication → Emails → SMTP Settings): a transactional provider of the owner's choice; sender `no-reply@cybere.co` (or a subdomain the provider verifies), sender name `JustSplit`; add the provider's SPF / DKIM records and a DMARC record in the `cybere.co` zone; send a test email from the dashboard                                                                                                                                                                                     |
| **L2** | O          | **Email confirmation on** (Authentication → Sign In / Providers → Email → "Confirm email"), only after L0 is deployed and L1 works. Keep "Secure email change" on                                                                                                                                                                                                                                                                                                                                                  |
| **L3** | O          | **Rate limits** (Authentication → Rate Limits): emails sent per hour to **60** (custom SMTP raises the ceiling; the built-in sender's tiny limit is why L1 exists); keep the per-IP defaults for sign-ups/sign-ins, token refreshes and verifications unless monitoring (B21) shows real users hitting them                                                                                                                                                                                                        |
| **L4** | O          | B18's manual screen-reader pass (NVDA, VoiceOver, TalkBack)                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **L5** | O          | **Invite-only beta** ([ADR 0032](../decisions/0032-invite-only-beta.md), migration `20260928000019_invite_only_beta.sql`). The gate is the **Before User Created** auth hook, which stays **off in production until your own address is in `signup_allowlist`** (section below). Then turn it on: Authentication → Hooks → Before User Created → Postgres function → schema `public`, function `hook_before_user_created` → enable. Needs L2 (confirmation) so a claimed invitation is tied to a confirmed address |
| **O1** | O          | Repository visibility: JustSplit is closed source for now and the repository is public. Making it private (Settings → General → Danger Zone) is the owner's decision; nothing in the cutover depends on it. If it goes private: GitHub Actions minutes become metered, and branch protection on a private repository needs a paid plan (Pro or Team) — check before relying on C3                                                                                                                                  |

**Check:** `node scripts/cutover/preflight.mjs --launch` (or `--phase post --launch`) shows `supabase.*.email-confirmation`,
`supabase.config.smtp` and `supabase.config.rate-limit.email` PASS.

#### L5 in detail: the invite-only beta

Run the SQL below in the Supabase dashboard (SQL Editor, as `postgres`) or with `psql`. Nothing here needs a deploy.

**Order matters** (the hook rejects everyone who is not allowlisted or holding a code, owner included):

1. Apply the migration (the normal `db-migrate` run puts the function in place; the hook is still off).
2. **Allowlist your own address first**, and any family you do not want to send a link to:

   ```sql
   insert into public.signup_allowlist (email, note)
   values ('you@example.com', 'owner')
   on conflict (email) do nothing;   -- lower case only: the column is checked
   ```

3. Turn the hook on (dashboard path above). Local development already has it on (`supabase/config.toml`,
   `[auth.hook.before_user_created]`).
4. Check with a private window: sign up with an address that is neither allowlisted nor invited. The form must
   fail with the invite-only message (API: HTTP 403, message `invite_required`). Sign up with your allowlisted
   address and confirm it works. If you are locked out, switch the hook off (below) and fix the allowlist.

**Day-to-day snippets**

```sql
-- Let one more person in by address (no code needed).
insert into public.signup_allowlist (email, note) values ('abuela@example.com', 'family')
on conflict (email) do nothing;

-- Give a member more invitations (the default is 5; 0 stops them inviting).
insert into public.invite_quotas (user_id, quota)
select id, 20 from auth.users where email = 'friend@example.com'
on conflict (user_id) do update set quota = excluded.quota;

-- Issue an invitation yourself (for someone with no inviter in the app). The code is shown ONCE;
-- send it as https://split.cybere.co/auth/signup/#invite=<code>. The second argument locks it to one address (or null).
select public.issue_owner_invite('Abuela', 'abuela@example.com');

-- Extend or widen an owner invitation (the SQL editor is not held to the member rules).
update public.app_invites set expires_at = now() + interval '30 days', max_uses = 3 where label = 'Abuela';

-- Turn an invitation off.
update public.app_invites set revoked_at = now() where label = 'Abuela' and revoked_at is null;

-- Who joined through which invitation (the owner only; no client can read this).
select i.label, r.email, r.at, r.user_id is not null as claimed
  from public.app_invite_redemptions r join public.app_invites i on i.id = r.invite_id
 order by r.at desc;
```

**Ending the beta.** Authentication → Hooks → Before User Created → **disable**. Sign-up is open again with no
code change or deploy; invitation links keep working as links (they just stop being required). Nothing else needs
cleaning: the invitation tables stay (they are the record of who invited whom). To close sign-up completely
instead (no new accounts at all), turn off Authentication → Sign In / Providers → "Allow new users to sign up".

Admin-API creates (`auth.admin.createUser`, service role) are not gated by the hook; they are how the test suites
create users, and the owner can use them from a trusted shell. Invitations by e-mail from the dashboard
("Invite user") **are** gated: allowlist the address first.

## 3. The cutover (under an hour)

Freeze: from C0 until C6 nobody merges into `inceptor` or `main`.

| Step   | Who | Minutes      | What                                                                                                                                                                                                                                                                                                                     | Check                                                                  |
| ------ | --- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| **C0** | A   | 3            | Run the preflight (the owner's run in P8, or again now)                                                                                                                                                                                                                                                                  | Exit 0                                                                 |
| **C1** | O   | 3            | **Freeze `main`.** Close #1, #50, #57 (and any other PR against `main`) **unmerged**, with a comment "Superseded by the cutover (ADR 0009); Dependabot will reopen against the new tree". The agent may close them with the owner's go-ahead: `gh api -X PATCH repos/ArtemioPadilla/JustSplit/pulls/<n> -f state=closed` | `github.open-prs` PASS; `github.ancestry` PASS                         |
| **C4** | A   | 2 (+ ~20 CI) | **Open the cutover PR** right after C1, so CI runs while the owner does C2–C3 (see §4 for the command and body)                                                                                                                                                                                                          | PR open; `Build & Check` and `RLS & contract (supabase start)` running |
| **C2** | O   | 2            | **Tag `next-final`** (§4) and add the tag ruleset                                                                                                                                                                                                                                                                        | `github.tag` PASS (`next-final = main`)                                |
| **C3** | O   | 5            | **Protect `main`** (§5)                                                                                                                                                                                                                                                                                                  | `github.main.protection.*` PASS                                        |
| **C5** | O   | 1            | When both required checks are green on the PR: **merge with "Create a merge commit"** (§4). Do not delete the `inceptor` branch (B22 does)                                                                                                                                                                               | `main^1 = next-final`, `main^2 =` the PR head (§4)                     |
| **C6** | A   | 15           | **Watch the push run on `main`**: `Build & Check`, `RLS & contract`, then `Deploy / Cloudflare Pages` (production); `DB Migrate` (no-op). Then `node scripts/cutover/preflight.mjs --phase post` and the smoke checks in §8                                                                                              | All green; preflight exit 0                                            |
| **C7** | O   | 5            | **Browser smoke** on `https://split.cybere.co` (§8, "In a browser")                                                                                                                                                                                                                                                      | Every item passes                                                      |
| **C8** | A   | 5            | Follow-up PR to `main`: ADR 0009's "Executed" line (merge SHA, PR number, date), plan B20 boxes ticked, SETUP §4 B20 rows dated. It goes through the new protection, which proves it                                                                                                                                     | Merged by the owner                                                    |

Abort rule: until C5, abort means "do not merge" and costs nothing. After C5, see §9.

## 4. Git mechanics

### Why a merge commit

`main` (tip `0b7fe92` on 2026-11-29) is an ancestor of `inceptor`; B1 deleted the Next tree inside `inceptor`'s
own history. Merging `inceptor` into `main` therefore needs no conflict resolution and produces a commit whose
tree **is** the tested `inceptor` tip, with:

- first parent = `next-final` (all 32 Next commits stay on `main`'s first-parent line);
- second parent = the `inceptor` tip CI tested and Cloudflare served as the preview (all 34 Track B commits stay
  reachable from `main` after B22 deletes the branch, so every `Tdd-Red: <sha>` trailer and every SHA quoted in
  the plan keeps resolving).

Squash would orphan those SHAs and fold ~860 files into one commit; rebase would rewrite them; a fast-forward is
not offered by GitHub's UI, needs a direct push (forbidden by C3) and leaves no commit marking the cutover. Full
reasoning: ADR 0009 decision 1.

### C2 — tag (owner, from any clone)

```sh
git fetch origin --tags
git rev-parse origin/main                                    # the SHA the preflight printed (0b7fe92… on 2026-11-29)
git merge-base --is-ancestor origin/main origin/inceptor && echo "main is an ancestor of inceptor"
git tag -a next-final origin/main -m "Last commit of the Next.js tree before the Astro cutover (plan B20, ADR 0009)"
git push origin refs/tags/next-final
```

Then Settings → Rules → Rulesets → **New tag ruleset**: name `next-final`, enforcement Active, target tags
matching `next-final`, rules **Restrict updates** and **Restrict deletions**, no bypass list.

### C4 — open the PR (agent)

The head is the `inceptor` branch itself, never a copy, so the second parent is the commit that was tested and
previewed.

```sh
gh api repos/ArtemioPadilla/JustSplit/pulls \
  -f title='B20: Cutover — replace the Next tree with the Astro tree' \
  -f head=inceptor -f base=main -F draft=false -F body=@cutover-pr-body.md
```

`cutover-pr-body.md` is the C4 block of [`cutover-pr-texts.md`](./cutover-pr-texts.md), copied to the session scratchpad
(not committed) with its placeholders filled; the same file has the C8 follow-up PR.

### C5 — merge (owner)

In the PR: the merge button's menu → **Create a merge commit** → title
`B20: cutover — merge inceptor into main (#<PR>)` → Confirm. Or from a terminal, pinning the head so a
last-second push to `inceptor` cannot slip in:

```sh
HEAD_SHA=$(gh api repos/ArtemioPadilla/JustSplit/pulls/<PR> --jq .head.sha)
gh api -X PUT repos/ArtemioPadilla/JustSplit/pulls/<PR>/merge \
  -f merge_method=merge -f sha="$HEAD_SHA" -f commit_title="B20: cutover — merge inceptor into main (#<PR>)"
```

### Verify (agent)

```sh
git fetch origin --tags
test "$(git rev-parse origin/main^1)" = "$(git rev-parse next-final^{commit})" && echo "first parent = next-final"
test "$(git rev-parse origin/main^2)" = "$(git rev-parse origin/inceptor)"      && echo "second parent = inceptor tip"
git diff --quiet origin/main origin/inceptor && echo "main's tree is inceptor's tree"
git log --first-parent --oneline -3 origin/main
```

## 5. Branch protection for `main` (C3)

Settings → Branches → Add branch ruleset (or classic rule) for `main`:

| Setting                                   | Value                                                      | Why                                                           |
| ----------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------- |
| Require a pull request before merging     | **on**, required approvals **0**                           | PRs only; a solo owner cannot approve their own PR            |
| Require status checks to pass             | **on**: `Build & Check`, `RLS & contract (supabase start)` | Owner decision; the same two jobs `deploy` needs              |
| Require branches to be up to date         | on                                                         | The tested commit is the merged commit                        |
| Require conversation resolution           | on (optional)                                              |                                                               |
| Require linear history                    | **off**                                                    | It forbids the cutover merge commit                           |
| Allow force pushes / deletions            | **off**                                                    |                                                               |
| Do not allow bypassing the above settings | **on**                                                     | A push to `main` is a production deploy, the owner's included |

`Deploy / Cloudflare Pages` and `Lint workflows (actionlint)` are not required (the first never runs on PRs).
The same through the API (owner's token; classic protection):

```sh
gh api -X PUT repos/ArtemioPadilla/JustSplit/branches/main/protection --input - <<'JSON'
{
  "required_status_checks": { "strict": true, "contexts": ["Build & Check", "RLS & contract (supabase start)"] },
  "enforce_admins": true,
  "required_pull_request_reviews": { "required_approving_review_count": 0 },
  "restrictions": null,
  "required_linear_history": false,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "required_conversation_resolution": true
}
JSON
```

`inceptor` keeps whatever protection it has until B22 deletes it.

## 6. Cloudflare Pages and DNS checks

Before (P2/P4) and after (C6). The preflight runs all of these; by hand:

```sh
# DNS: proxied by Cloudflare (104.x / 172.6x / 2606:4700:… addresses)
dig +short split.cybere.co A;  dig +short split.cybere.co AAAA
dig +short justsplit.cybere.co AAAA
# Redirect: 301, same path and query
curl -sI "https://justsplit.cybere.co/expenses/list/?a=1" | grep -i -E '^HTTP|^location'
# Pages project (token with Pages read)
curl -s -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/pages/projects/justsplit" \
  | jq '.result | {production_branch, subdomain, domains}'
curl -s -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/pages/projects/justsplit/domains" \
  | jq '.result[] | {name, status}'                # split.cybere.co active
```

Dashboard, after C6: Workers & Pages → `justsplit` → Deployments shows a **Production** deployment for the
merge commit's SHA, and `split.cybere.co` is listed as Active under Custom domains.

## 7. Supabase production settings (reference)

| Area              | Setting                                                          | Value                                                                                                   | Gate         |
| ----------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------ |
| URL Configuration | Site URL                                                         | `https://split.cybere.co`                                                                               | cutover (P3) |
|                   | Redirect URLs                                                    | `https://split.cybere.co/auth/callback/`, `https://*.justsplit.pages.dev/auth/callback/`; no local URLs | cutover (P3) |
| Providers         | Email on, sign-ups allowed; Google off; anonymous off            |                                                                                                         | cutover (P3) |
|                   | Minimum password length 8                                        |                                                                                                         | cutover (P3) |
| Attack Protection | CAPTCHA off (until the app supports it)                          |                                                                                                         | cutover (P3) |
| Emails            | Custom SMTP, verified sender on `cybere.co`, SPF/DKIM/DMARC      |                                                                                                         | launch (L1)  |
| Providers → Email | Confirm email **on**, secure email change on                     | after L0                                                                                                | launch (L2)  |
| Rate Limits       | Emails sent: 60/hour; other limits at their defaults             |                                                                                                         | launch (L3)  |
| Database          | Migrations applied by `db-migrate.yml`; `db:audit` shows no diff |                                                                                                         | cutover (P3) |

The preflight reads the public `/auth/v1/settings` with the publishable key, and the full auth config through
the Management API when `SUPABASE_ACCESS_TOKEN` is set (GET only). The B18 test account lives in the same
project (previews and production share it, spec D5): delete it in Authentication → Users after B21, or keep it
on purpose for smoke runs.

## 8. Post-cutover smoke checks (C6, C7)

### From a terminal (agent)

```sh
node scripts/cutover/preflight.mjs --phase post            # exit 0
S=https://split.cybere.co
curl -sI $S/ | grep -i -E '^HTTP|content-security-policy|strict-transport-security|x-frame-options|x-content-type-options'
curl -sI $S/ | grep -i x-robots-tag || echo "no X-Robots-Tag (good: production is indexable)"
curl -s  $S/ | grep -o '<link rel="canonical"[^>]*>'           # https://split.cybere.co/
curl -sI $S/expenses/abc | head -1                             # 404 (the app shell)
curl -sI "$S/expenses/new?event=x" | grep -i -E '^HTTP|^location'   # 308 to /expenses/new/?event=x
for p in landing/ about/ help/ auth/signin/ auth/signup/ llms.txt robots.txt sitemap-index.xml manifest.webmanifest sw.js; do
  printf '%-24s %s\n' "$p" "$(curl -s -o /dev/null -w '%{http_code}' "$S/$p")"; done            # all 200
curl -sI https://justsplit.pages.dev/ | head -1               # 200 (production alias)
```

### In a browser (owner), with DevTools console open

1. `https://split.cybere.co/` loads with **no console error** (a CSP violation is a console error naming the
   blocked source: a bug, ADR 0016).
2. Sign up with a real address (if L2 is on: the email arrives through the custom SMTP, the link lands on
   `/auth/callback/` and signs you in) or sign in with the owner's account.
3. Create a group, an event, an expense with a receipt image; open the expense detail (the receipt loads
   through a signed URL); record a settlement; export CSV.
4. DevTools → Network → Offline: the last data stays readable, write controls show the offline sentence; back
   online.
5. Sign out; the persisted cache is cleared (Application → IndexedDB has no `justsplit:query` data).
6. Install prompt / "Add to Home Screen" shows the JustSplit icon.
7. `https://justsplit.cybere.co/` lands on `https://split.cybere.co/`.

## 9. If something goes wrong after the merge

- **The deploy job failed:** read the job log (missing variable or secret is named, never its value), fix
  through a PR to `main`; the push redeploys. Nothing was published, so the domain still serves nothing.
- **Production is broken:** fix forward with a PR. With an earlier production deployment available: Cloudflare
  dashboard → `justsplit` → Deployments → that deployment → **Rollback to this deployment**. The **first**
  production deployment has no predecessor: to take the site down while fixing, remove `split.cybere.co` from
  the project's Custom domains (or add a zone rule answering 503 for the host), and add it back after the fix.
- **A migration problem:** `db-migrate.yml` dispatch (`status`, then `rollback` for the last migration only if
  it is safe); never hand-edit production.
- **Not a rollback:** `git revert -m 1` of the merge (nothing can serve the Next tree), Firebase (deleted by
  decision). The Next code stays at `next-final`.

## 10. After the cutover

- **B21** (14 days): watch Cloudflare deployments, `ci.yml`'s deploy job, FeedbackFAB issues, Supabase logs
  (auth errors, RLS denials, Realtime), CSP reports in real browsers; point `.lighthouserc.json` and
  `src/tests/lighthouse-config.test.ts`'s `STAGING` constant at `https://split.cybere.co` and run `npm run perf`.
- **B22** ("delete staging"): delete the `inceptor` branch (its preview alias goes with it) and its protection
  rule; delete old preview deployments in the dashboard if wanted; keep the `*.justsplit.pages.dev` redirect
  entry in Supabase (every branch still gets a preview); archive `docs/refactor-plan.md`; bump `@cyber-eco/*`
  when H2 ships.
- **CLAUDE.md conventions** after cutover: every PR targets `main` (`phase-4/…` branches), as the cleanup PR
  wrote.
