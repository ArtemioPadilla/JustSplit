# Runbook: CI cost guardrails

GitHub Actions minutes are free on public repos but billed on private ones
(`GitHub Pro` includes 3,000 min/month). Coding agents can burn that in days
by pushing often. JustSplit ported the guardrails of Inceptor #334 that fit its
`ci.yml` (B21m); the first one below is the only hard cap.

## 1. Set a spending limit (the hard cap, do this first)

In GitHub: **Settings (account or organization) > Billing and licensing >
Budgets and alerts**. Create a budget for **Actions**, set a monthly amount
(use `0` to stay inside the included minutes), enable **stop usage when the
budget is exceeded**, and add alert thresholds (for example 50% and 90%).

Without "stop usage", GitHub keeps billing past your included minutes.
Everything below only reduces the rate of spending; it cannot stop it.

## 2. What `ci.yml` does by itself

| Guardrail                                                                                               | Where              |
| ------------------------------------------------------------------------------------------------------- | ------------------ |
| Superseded runs of one branch are cancelled (`concurrency`)                                             | `ci.yml`           |
| Docs-only pull requests skip every heavy step (short allowlist `DOCS_ONLY` in `scripts/ci-changes.mjs`) | `Changes gate` job |
| The heavy RLS & contract job (Supabase stack, contract suite, live smoke) is one of those skipped steps | `ci.yml`           |
| Deploys never cancel mid-upload                                                                         | `deploy.yml`       |

### Required checks stay correct

`main` requires **Build & Check** and **RLS & contract (supabase start)**. A
job skipped by its own `if` reports "skipped", which is not a run, so neither job
has a job-level skip condition on the gate: both always run and report under
their own names (green-by-running), and only their _steps_ are gated. A
docs-only PR therefore pays for two runners that check out the repository and
exit (about 2 billed minutes), not for `npm ci`, the Supabase image pulls, the
Chromium installs and the suites.

- The gate is fail-safe: heavy steps run when
  `needs.changes.outputs.heavy != 'false'` (so also when `changes` fails or is
  unknown), never `== 'true'`. Steps use `success() && ...`, and the "Stop the
  stack" step `always() && ...`, so it runs only when the stack was started.
- The `Changes gate` job runs on `pull_request` only. On a push (branches,
  `main`) it is skipped, the output is empty and counts as heavy: pushes always
  run the full CI, and the deploy job `needs` both required jobs.
- The `DOCS_ONLY` allowlist holds only files nothing reads: not the tests, not
  the `check` scripts, not the build. `CLAUDE.md`, `README.md`, `LICENSE`,
  `AGENTS.md`, `SETUP.md`, `docs/decisions/` and `docs/runbooks/` are read by tests or scripts, so they
  run the full CI. `src/tests/ci-changes.test.ts` fails if an entry becomes read.
  The diff uses `--no-renames` so a file moved into an allowlisted folder still
  counts at its old path.
- Name only `Build & Check` and `RLS & contract (supabase start)` in branch
  protection (never `Changes gate`).

## 3. What was not ported from Inceptor, and why

- **Draft PRs failing fast, `ready_for_review` and push-only-on-`main`.** JustSplit
  deploys previews from branch pushes (`deploy.yml`, `scripts/pages-target.mjs`),
  so branch pushes must keep triggering `ci.yml`.
- **The daily budget breaker (`scripts/ci-budget.mjs`, `ci:override`) and the
  opt-in Claude Code push hook.** Not needed for this guardrail set; the spending
  limit in section 1 is the cap. Port them if the run count becomes a problem.

## 4. Tuning checklist

- [ ] Budget with "stop usage" and alerts (section 1)
- [ ] Required checks set in branch protection: `Build & Check`, `RLS & contract (supabase start)`
- [ ] Review the `DOCS_ONLY` allowlist in `scripts/ci-changes.mjs` when a test starts reading a doc
