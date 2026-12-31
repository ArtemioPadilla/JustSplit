# 0009 — Cut over `main` to the Astro tree and delete Firebase

## Status

`Accepted` — `risk:high` (it replaces production, deletes a cloud project with no way back and changes who
can push to `main`). Decided by the owner (2026-10-03, recorded in [ADR 0016](./0016-cloudflare-pages-at-split-cybere-co.md),
and restated 2026-11-29 for B20); written in the B20 prep PR, before the cutover, so the runbook can follow
it. **Executed:** _fill in at cutover: merge commit SHA, PR number, date_.

Supersedes the rollback model of spec D5 (a 14-day Firebase window with DNS re-pointing) and the two
Firebase end states the plan's B20 entry once offered (see Supersedes).

Date: 2026-11-29 (plan B20 prep)

## Context

Track B rebuilt JustSplit on the `inceptor` branch: Astro static output with React islands, Supabase behind
the CyberEco data layer, Cloudflare Pages at `https://split.cybere.co` (ADR 0016). `main` still holds the
frozen Next.js 15 tree (32 commits, tip `0b7fe92` on 2026-11-29), whose deploy workflows were deleted in #2.
The questions this ADR answers:

1. **How does `main` become the Astro tree** without losing either history, and so that `main` is plainly
   "the Next tree, then one cutover, then the Astro tree"?
2. **What happens to Firebase** (project `justsplit-eef51`: Auth, Firestore, Hosting with a Next SSR backend
   in `us-central1`)?
3. **What protects `main`** once it is the production branch of the Pages project, i.e. once a push to it
   is a production deploy?
4. **What is the rollback**, given that the Next site cannot run on Pages and Firebase will be gone?
5. **What must be true of Supabase Auth before strangers can sign up?**

Facts that shape the answers (verified 2026-11-29; `scripts/cutover/preflight.mjs` re-checks each one):

- `main` is an **ancestor** of `inceptor` (`git merge-base origin/main origin/inceptor` = `main`'s tip;
  `inceptor` is 34 commits ahead, 0 behind). B1 deleted the Next tree inside `inceptor`'s own history, so a
  merge of `inceptor` into `main` is conflict-free and its tree is exactly `inceptor`'s tree.
- Nobody ever used the `*.web.app` app and Firestore holds no data anyone keeps (owner, ADR 0016).
- Several `inceptor` commits carry `Tdd-Red: <sha>` trailers that name other `inceptor` commits by SHA;
  centinela's TDD check and the plan's "Landed" notes rely on those SHAs resolving.
- B22 deletes the `inceptor` branch after the cutover.
- The repository is public today; the owner intends JustSplit to be closed source for now. Changing the
  visibility is the owner's decision and is not done by this ADR.

## Decision

### 1. One merge commit: `inceptor` into `main`

The cutover is **one pull request whose head is the `inceptor` branch itself and whose base is `main`,
merged with "Create a merge commit"** (never squash, never rebase, never a fast-forward push).

- The merge commit's **first parent is `next-final`** (the last Next commit) and its **second parent is the
  `inceptor` tip that CI tested and Cloudflare already served as the preview**. Its tree equals that tip's
  tree, so nothing of the Next tree survives (the "wholesale replacement" comes from `inceptor`'s history,
  where B1 deleted it), and nothing of `inceptor` is altered.
- `git log --first-parent main` reads: the Next history, the cutover, then every later PR. `git log main`
  still reaches all 34 Track B commits after B22 deletes the branch, so `Tdd-Red:` trailers, `git blame` and
  the SHAs quoted in the plan keep resolving.
- **Squash rejected**: it would collapse ~860 files and 34 reviewed commits into one, orphan every Track B
  SHA once `inceptor` is deleted (the trailers and plan notes would point at commits that are eventually
  garbage-collected), and make `git blame` useless for the whole app.
- **Rebase rejected**: it rewrites all 34 SHAs (same broken trailers), and the deployed preview commit would
  no longer be the commit on `main`.
- **Fast-forward rejected**: GitHub's UI cannot do it (only a direct push, which protection forbids), and it
  leaves no single commit that marks the cutover.
- Repository setting "Allow merge commits" stays on, and `main`'s protection must **not** enable "Require
  linear history" (it would forbid this merge). Whether ordinary PRs later default to squash is a separate,
  reversible preference.

### 2. Tag `next-final`, then protect it

Before the merge, the owner tags `main`'s tip as **`next-final`** (an annotated tag) and pushes it. It is the
only name for the Next tree once `main` moves. A **tag ruleset** (Settings → Rules → Rulesets → New tag
ruleset, target `next-final`, restrict updates and deletions) keeps it from being moved or deleted by
accident. The preflight fails if the tag exists and does not equal `main`'s tip before the merge.

### 3. `main` protection

Set before the cutover PR is merged (the PR itself is the first change that goes through it):

- require a pull request; **0 required approvals** (a solo owner cannot approve their own PR; the required
  checks are the gate);
- require status checks **`Build & Check`** and **`RLS & contract (supabase start)`**, and require the branch to
  be up to date;
- no force pushes, no deletion; "Require linear history" **off** (decision 1);
- "Do not allow bypassing the above settings" on, so the owner's own pushes go through the gate too: a push
  to `main` is a production deploy.

`Deploy / Cloudflare Pages` is not a required check: it runs only on pushes, after the two required jobs
(`needs: [build, rls]`, ADR 0016), so it can never be red on a PR.

### 4. Firebase is deleted, with no export, no window and no stub

The project `justsplit-eef51` is deleted (owner decision): **no Firestore export, no rollback window, no
"we moved" page**. Nobody used the app and there is no data to keep. Deleting the project also removes
the App Hosting / frameworks backend that would otherwise try to build `main` after the merge, the
Hosting sites, the Auth users, Firestore, the service accounts and their keys. The repository's leftovers
(`firebase.json`, `.firebaserc`, `firestore.indexes.json`, `apphosting*.yaml`,
`docs/development/firebase-deployment.md`) are deleted in the cutover-cleanup PR, and the
`FIREBASE_SERVICE_ACCOUNT*` secrets are deleted. The procedure is
[`docs/runbooks/firebase-retirement.md`](../runbooks/firebase-retirement.md). It can run at any time before
the cutover; nothing depends on Firebase.

Google Cloud keeps a deleted project restorable for about 30 days before purging it. That is the platform's
behaviour, **not a rollback plan**: nothing in this ADR relies on it, and the Next app could not be restored
by it anyway (its SSR backend was never redeployed after #2).

### 5. One canonical origin

`https://split.cybere.co` is canonical; `https://justsplit.cybere.co` answers 301 to the same path and query
on it (a zone Redirect Rule, ADR 0016). The CyberEco Hub links the old name and keeps working.

### 6. Staging goes away after the cutover

The `inceptor` preview (`https://inceptor.justsplit.pages.dev`) is the staging site until the cutover. In B22
the `inceptor` branch is deleted, with its branch protection and its preview alias, and old preview
deployments may be deleted in the dashboard. Every branch still gets its own preview; there is no permanent
pre-production site. Supabase is shared by previews and production (spec D5), so "deleting staging"
deletes no database: the B18 test account is removed or kept on purpose (runbook).

### 7. Supabase Auth launch gates

Before **public launch** (inviting anyone who is not the owner), production Supabase Auth must have:
**email confirmation on**, **custom SMTP** (the built-in sender is rate-limited to a handful of emails per
hour and is not meant for production) and an email rate limit that fits sign-ups plus password resets. The
cutover itself only requires the URL configuration, the email provider on, Google off, sign-ups open and
CAPTCHA off; the preflight reports the launch gates separately (`--launch` makes them blocking).

**Known blocker found while writing this ADR (not fixed here: it is application code):** with email
confirmation on, `supabase.auth.signUp` returns a user and **no session**. The sign-up form
(`SignUpForm.tsx`) then shows "Account created — redirecting…" and navigates to the next page, where the
route guard sends the person to sign-in with no word about the email they must confirm. `signUp` also passes
no `emailRedirectTo`, so the confirmation link lands on the Site URL rather than `/auth/callback/`. The local
stack runs with `enable_confirmations = false` (`supabase/config.toml`), so no test has ever exercised this
path. It must be fixed (and covered by the live smoke with confirmations on, through the local stack's mail
catcher) **before** confirmation is turned on; the runbook's step L0 tracks it.

### 8. Rollback

- **Before the merge:** do not merge. Nothing has changed for anyone; the tag and the protection can stay.
- **After the merge, a bad deployment:** fix forward with a PR (the gate runs, the push deploys). Once there
  is more than one production deployment, Cloudflare dashboard → Workers & Pages → `justsplit` →
  Deployments → a previous production deployment → "Rollback to this deployment" (instant, no rebuild), or
  re-run the CI run of an older `main` commit (ADR 0016).
- **The first production deployment has no predecessor.** Before the cutover `split.cybere.co` served
  nothing, so "rolling back" the first deployment means taking the domain offline while fixing forward:
  remove the custom domain from the Pages project, or add a zone rule that answers 503 for the host.
- **`git revert -m 1 <merge>` is not a rollback.** It restores the Next tree in git, but nothing can serve it:
  Pages cannot run its SSR function and Firebase is deleted. The Next tree stays reachable as `next-final`.
- **There is no Firebase rollback, by decision.**

## Alternatives

- **Keep Firebase alive 14 days (spec D5) or keep only Hosting with a "we moved" page (the plan's old end
  state b).** Rejected by the owner: there are no users to roll back to and no data to keep, and a live
  project is a live attack surface and a bill.
- **Export Firestore before deleting.** Rejected: there is nothing in it anyone keeps.
- **Squash, rebase or fast-forward the cutover.** Rejected in decision 1.
- **Replace `main` by force-pushing `inceptor` over it** (or renaming branches). Rejected: it discards
  `main`'s 32 commits from `main`'s history (they would survive only under the tag), it needs protection
  turned off, and it bypasses the gate for the most consequential push of the project.
- **Make `inceptor` the default branch and retire `main`.** Rejected: `main` is the Pages production
  branch, `ci.yml` / `db-migrate.yml` / Dependabot all key on it, and contributors expect it.
- **Require one approving review on `main`.** Rejected for now: the owner is the only maintainer and GitHub
  does not let an author approve their own PR. Revisit when there is a second maintainer.

## Consequences

**Positive** — `main` is production and can only change through a green PR; the cutover is one commit that
reads clearly in history; all Track B history and TDD evidence survive the deletion of `inceptor`; Firebase's
cost and attack surface are gone; one canonical origin with a redirect for the old name; the preflight turns
"are we ready?" into a table anyone can re-run.

**Negative** — there is no way back to the Next app as a running site (only as code under `next-final`); the
first production deployment cannot be "rolled back" in Cloudflare, only taken offline; the owner's own pushes
to `main` now need a PR; email confirmation cannot be turned on until the sign-up flow handles it (L0).

**Neutral** — the repository's visibility is unchanged by this ADR (owner's decision, runbook O1); Dependabot
PRs open against the Next tree are closed unmerged and reappear against the new tree; previews keep sharing
the production Supabase project, as since B2a.

## Stakeholder Analysis

| Stakeholder                                                       | Impact                                                                                                                                                                                                                                                                        | Mitigation                                                                                                                                                                                    |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| People who will use JustSplit                                     | Get the new app at its permanent URL with an enforced CSP and HSTS. Nobody loses anything: the old app had no users and no data anyone keeps. Until the launch gates pass, sign-up does not confirm emails, so an address could be registered by someone who does not own it. | Launch gates (decision 7): nobody is invited until `preflight --launch` passes; L0 fixes the sign-up flow before confirmation is turned on.                                                   |
| People following an old link (`justsplit.cybere.co`, the Hub)     | Redirected, path and query kept.                                                                                                                                                                                                                                              | 301 zone rule, checked by the preflight.                                                                                                                                                      |
| Anyone with a `*.web.app` / `*.firebaseapp.com` bookmark          | The URL stops answering.                                                                                                                                                                                                                                                      | Accepted: nobody used it (owner). No stub by decision.                                                                                                                                        |
| The owner                                                         | Performs the irreversible steps (Firebase deletion, merge); loses direct pushes to `main`; holds a Supabase personal access token briefly for the preflight.                                                                                                                  | Numbered runbook with owner and agent steps and a check after each; the tag and its ruleset keep the Next tree; the preflight is GET-only and the runbook says to revoke the token after use. |
| Contributors and agents                                           | `main` takes PRs only, with two required checks; Track B PRs stop targeting `inceptor` (CLAUDE.md is updated in the cleanup PR); history and `Tdd-Red` SHAs stay valid.                                                                                                       | Merge commit (decision 1); protection documented in the runbook and checked by the preflight.                                                                                                 |
| Security reviewers                                                | `main` becomes a production deploy trigger; branch protection plus `needs: [build, rls]` gate it; Firebase credentials and service-account keys disappear with the project.                                                                                                   | Decisions 3 and 4; no bypass; the preflight flags leftover `FIREBASE_SERVICE_ACCOUNT*` secrets and missing protection.                                                                        |
| The CyberEco ecosystem (Hub, future apps)                         | JustSplit becomes the second app on the CyberEco data layer in production; the cutover/retirement pattern is reusable (Track C).                                                                                                                                              | This ADR, the runbooks and the preflight are written to be copied.                                                                                                                            |
| Vulnerable users (low vision, screen readers, non-native readers) | The app they get is the audited one; the manual screen-reader pass is a launch gate, not a cutover gate.                                                                                                                                                                      | B18's manual pass is listed as launch gate L4.                                                                                                                                                |

## Supersedes

- Spec D5's rollback ("the Firebase project stays alive 14 days after cutover", DNS re-pointing to Firebase
  Hosting) and the matching row of spec §5 (Risks).
- The plan's earlier B20/B21 wording: the 14-day Firebase window, end states (a)/(b), and the
  "Definition of done" line about deleting Firebase "after the 14-day window".
- Not superseded: ADR 0016 (hosting, deploy, headers) stands as written; this ADR relies on it.

## References

- Runbooks: [`docs/runbooks/cutover.md`](../runbooks/cutover.md),
  [`docs/runbooks/firebase-retirement.md`](../runbooks/firebase-retirement.md),
  [`docs/runbooks/staging.md`](../runbooks/staging.md)
- Preflight: `scripts/cutover/preflight.mjs`, `src/tests/cutover-preflight.test.ts`
- Plan B18, B20, B21, B22: `docs/superpowers/plans/2026-09-18-inceptor-migration.md`
- Spec D1, D5: `docs/superpowers/specs/2026-09-18-inceptor-migration-design.md`
- [ADR 0016](./0016-cloudflare-pages-at-split-cybere-co.md) (Cloudflare Pages, headers, deploy gate, rollback of a deployment)
- SETUP.md §4 ("B20a" owner steps)
