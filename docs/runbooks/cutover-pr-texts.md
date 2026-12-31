# Cutover PR texts (runbook steps C4 and C8)

Ready-to-use bodies for the two pull requests of cutover day ([`cutover.md`](./cutover.md) §3). Copy the block into a
file in the session scratchpad, fill the `<…>` placeholders, and pass it with `-F body=@file`. Nothing here is a secret.

There is no GitHub issue for B20 today (the plan's issues were not all filed). Either file one first and keep the
`Closes #` line, or delete that line.

## C4 — the cutover PR (`inceptor` → `main`)

Opened by the agent right after C1, with the `inceptor` branch itself as the head:

```sh
gh api repos/ArtemioPadilla/JustSplit/pulls \
  -f title='B20: Cutover — replace the Next tree with the Astro tree' \
  -f head=inceptor -f base=main -F draft=false -F body=@cutover-pr-body.md
```

Body:

````markdown
## Summary

Plan **B20**: the cutover. Merging this PR makes `main` the Astro tree (Astro 7 + React 19 islands, Supabase
through the CyberEco data layer) and publishes it to Cloudflare Pages at `https://split.cybere.co` (ADR 0016).
Decision and rollback: [ADR 0009](docs/decisions/0009-cutover-and-firebase-retirement.md). Procedure:
`docs/runbooks/cutover.md`.

> **Merge with "Create a merge commit". Do not squash. Do not rebase. Do not delete `inceptor`** (B22 does).
> The merge commit's first parent is `next-final` (the last Next commit) and its second parent is this head, so
> every Track B commit, and every `Tdd-Red:` trailer that names one, stays reachable from `main`.

- `main` is an ancestor of `inceptor` (verified by the preflight): the merge has no conflicts and its tree is
  exactly this head's tree. The Next tree was deleted in B1 inside `inceptor`'s history.
- Tagged: `next-final` = `<sha of main before the merge>` (C2), protected by a tag ruleset.
- `main` is protected (C3): PR required, `Build & Check` and `RLS & contract (supabase start)` required.
- Migrations: already applied by `db-migrate.yml`; the merge push runs it again as a no-op.
- Firebase: project deleted (`docs/runbooks/firebase-retirement.md`), no export, no window (ADR 0009).

Closes #<B20 issue>

## Preflight (C0)

```text
<paste the output of: node scripts/cutover/preflight.mjs>
```

## After the merge (C6–C8)

The push runs `ci.yml`: `Build & Check`, `RLS & contract`, then `Deploy / Cloudflare Pages` publishes production.
The agent then runs `node scripts/cutover/preflight.mjs --phase post` and the smoke checks in the runbook's §8; the
owner does the browser smoke. Rollback: fix forward; the first production deployment has no predecessor, so
"taking it down" means removing the custom domain (ADR 0009 decision 8). `git revert` is not a rollback.

## Ethics & UX checklist (tier 2, `risk:high`)

**1. Intent declared**

> Put the rebuilt app in front of people at its permanent URL. It serves people who split shared expenses: one
> canonical, faster, stricter app in place of an unused Firebase one.

**2. No deception, no coercion**

> Nothing changes for any existing user: the old app had none. Signing up is voluntary, and the copy describes
> what happens. Until the launch gates pass, nobody is invited (runbook L0–L4).

**3. Asymmetric persistence justified**

> N/A: the cutover adds no nagging, retrying or auto-reopening behaviour.

**4. Borrowed credibility honest**

> N/A: no badges, charts or authority claims are added.

**5. Emotional cues reciprocal**

> N/A: no emotional copy is added.

**6. Surveillance overt and supportive**

> No analytics is added (Cloudflare Web Analytics injection stays off, ADR 0016). FeedbackFAB sends only what the
> person writes and chooses to submit.

**7. Vulnerable-group impact considered**

> The app passed the automated accessibility layers (axe, the tree invariants, the virtual screen reader, B19d).
> The manual screen-reader pass is launch gate L4, before anyone is invited.

**8. Unintended-but-predictable outcomes named**

> A public URL before email confirmation would let someone register an address they do not own: confirmation is
> launch gate L2, behind L0 (the sign-up flow) and L1 (SMTP). Deleting Firebase cannot be undone, by decision.
> The first production deploy cannot be "rolled back", only taken offline.

## Mechanical checks

- [x] `npm run check` passes (CI on this head)
- [x] RLS & contract suite green (CI on this head)
````

## C8 — the follow-up PR (to `main`, after the cutover)

Branch `phase-4/issue-B20-cutover-record` from `main`. It is the first ordinary PR through the new protection,
which proves it. Changes:

- ADR 0009, Status: replace `_fill in at cutover: merge commit SHA, PR number, date_` with
  `<merge sha>, #<cutover PR>, <YYYY-MM-DD>`;
- plan B20: tick the boxes that are now true (tag and protection, merge, cleanup, Firebase, acceptance), with the
  date;
- SETUP.md §4: tick and date the B20a rows that are done and the B20 row;
- CHANGELOG.md: move the `v0.5 - Cutover` section under a dated heading.

Title: `docs(cutover): record the B20 cutover (#B20)`. Body:

````markdown
## Summary

Records the B20 cutover that merged in #<cutover PR> (`<merge sha>`, <YYYY-MM-DD>): ADR 0009's "Executed"
line, the plan's B20 boxes, SETUP.md §4 owner rows, and the CHANGELOG release heading. Docs only.

`node scripts/cutover/preflight.mjs --phase post`:

```text
<paste the output>
```

## Ethics & UX checklist

Tier 0 (docs only): no item required.

## Mechanical checks

- [x] `npm run check` passes
````
