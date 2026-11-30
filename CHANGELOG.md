# Changelog

All notable changes to JustSplit are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow the
plan's milestones.

## [Unreleased]

### v0.5 - Cutover (plan B18–B22)

- **Production moves to the Astro tree** at `https://split.cybere.co` on Cloudflare Pages (ADR 0016), with an
  enforced CSP, HSTS and per-branch previews; `justsplit.cybere.co` redirects to it. `main` becomes this tree
  through one merge commit of `inceptor`; the last Next.js commit is tagged `next-final` (ADR 0009).
- `main` is protected: pull requests only, `Build & Check` and `RLS & contract (supabase start)` required.
- Pre-launch audit fixes (B21a–B21l, #72), Astro 7 (#75), flaky-test fixes (#74), Prettier enforced in
  `npm run check` (#76).
- Cutover runbook, Firebase retirement runbook and the read-only preflight `scripts/cutover/preflight.mjs` (#59).
- **Removed**: Firebase. The project `justsplit-eef51` is deleted with no export or rollback window (nobody used
  it), and `firebase.json`, `.firebaserc`, `firestore.indexes.json`, `apphosting*.yaml` and
  `docs/development/firebase-deployment.md` are gone from the repository.

### Added

- **Astro tree (Track B, branch `inceptor`)**: Inceptor scaffold grafted — Astro 5 + React 19 islands +
  Tailwind v4 + Base UI/shadcn, TanStack Query, Nano Stores, PWA, GitHub Pages deploy workflow,
  the Inceptor component/lib manifest with its tests, `/showcase`, `/llms.txt`; `npm run check` is
  now `astro check` + tsc + Vitest + ESLint + pragma check + build (B1).
- Inceptor workflow: `CLAUDE.md`, `prometeo` / `forja` / `centinela` sub-agents, ethics /
  governance / forbidden-imports checklists, `doctor` / `monday` / `ship` commands, ADR 0001 (#3).
- CI quality gate `Build & Check` + actionlint, and the Supabase migrations workflow (#5).
- `SETUP.md` with secrets, workflows and the owner-actions log (#6).
- Issue and PR templates, CODEOWNERS, Dependabot (GitHub Actions), AI issue triage, and a
  plan-driven issue bootstrap (`scripts/create-issues.sh`) (#7).
- `docs/INDEX.md`, `ROADMAP.md`, this changelog, `SECURITY.md`, `CODE_OF_CONDUCT.md`.

### Changed

- `npm run check` is the umbrella gate (lint → type-check → test → build) and runs without any
  secret; the production build gate uses placeholder Firebase config (#4).
- Migration spec and plan re-platformed on Supabase via the CyberEco data layer (#2).

### Removed

- The Next.js tree (`src/`, Jest, `next.config.js`) on the `inceptor` branch; `main` keeps it frozen until cutover (B1).
- Firebase Hosting deploy workflows; committed junk files, shadow pages and duplicate modules (#2).

### Known

- 7 Jest suites that already failed on `main` are skipped with the Track B issue that rewrites them (#4).
