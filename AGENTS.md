# AGENTS.md

Instructions for any coding agent working in this repository (Claude Code,
Codex, Cursor, Copilot, Gemini, ...). Tool-specific context lives in
`CLAUDE.md`; this file holds the rules that apply whatever agent you are.

## CI budget

GitHub Actions minutes cost real money on private repositories. Inceptor, the
template this project derives from, once burned more than twice its monthly
included minutes in five days: agents pushed constantly to many PRs and every
push ran the full CI. JustSplit's CI is heavier than most (a Supabase stack, two
Chromium smokes and a live end-to-end run per push), so treat CI minutes as a
budget you spend, not a free oracle.

1. **Validate locally before pushing.** Run `npm run check` (the umbrella gate),
   and `npm run check:a11y` / `npm run check:offline` when you touched UI or the
   service worker, on your machine first. CI confirms; it does not discover.
2. **Push once per ready PR.** Iterate locally or on a **draft** PR with few
   pushes; every push to a branch with an open PR starts a full CI run (a draft
   is not cheaper here: JustSplit does not special-case drafts, because its
   branch pushes also drive the Cloudflare preview deploys). A docs-only diff
   (see `docs/runbooks/ci-cost.md`) skips the heavy steps on its own.
3. **Do not "update branch with main"** (the button, `git merge main`, rebase
   plus force-push) unless there is a real conflict. Every update re-runs CI.
4. **No parallel mass sweeps** over many PRs (rebasing, re-running, relabelling,
   dispatching workflows across a list of PRs).
5. **Estimate and ask the human first** before any action that would trigger
   more than about 10 CI runs (a batch of pushes, re-runs, dispatches or
   merges). Say the number you expect.
6. **Do not re-run failed jobs blindly.** Read the log, fix locally, push once.
7. **Never add a job-level `if` to a required job** (`Build & Check`,
   `RLS & contract (supabase start)`): a skipped required check is not a run.
   Gate its steps instead, as `ci.yml` does.

How the guardrails work (the `changes` gate, the required checks and the
GitHub-side spending limit) is in `docs/runbooks/ci-cost.md`. Humans: set an
Actions budget with **stop usage** and alerts, see the runbook.
