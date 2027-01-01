# Changelog

All notable changes to JustSplit are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow the
plan's milestones.

## [Unreleased]

### Privacy notice names CyberEco

- **The notice describes the app on the hub** (owner, 31 Dec 2026). Receipts, friends and the row-level-security sentence are gone; it says records belong to a group, are kept as versions and stay with the group, that preferences stay on the device, and that password, name, picture, data download and account deletion are at CyberEco, with `info@cybere.co` for anything else. Google sign-in is no longer listed, and deletion no longer goes through a public GitHub issue.
- **CyberEco, based in Mexico City, is responsible for your data** (owner decision, 31 Dec 2026). `/privacy` no longer names a person, says you sign in with your CyberEco account, and lists CyberEco (which stores with Supabase and serves with Cloudflare) in place of Supabase. Still a draft a lawyer has not reviewed.

### Move to the CyberEco hub, step 6

- **The deploy can build the hub backend** (ADR 0034). `deploy.yml` passes `PUBLIC_JUSTSPLIT_BACKEND`, `PUBLIC_CYBERECO_CONNECT`, `PUBLIC_CYBERECO_HUB_URL` and the groups notice's version and sha256 from repository variables. With `PUBLIC_JUSTSPLIT_BACKEND=hub` it needs no Supabase pair, fails fast unless `PUBLIC_CYBERECO_CONNECT=true`, and warns while the groups notice is not set; the cutover preflight checks the same. SETUP.md lists the variables. The default backend and its checks are unchanged.

### Move to the CyberEco hub, step 5

- **No sign-in step when CyberEco is already open** (ADR 0034 §10, on `PUBLIC_JUSTSPLIT_BACKEND=hub` only). `/auth/signin/` goes to CyberEco by itself instead of waiting for "Continue with CyberEco". A person already signed in at cybere.co comes straight back signed in: JustSplit is a first-party app, so the hub asks for no code and no consent. Anyone else signs in at CyberEco as before. Right after signing out here, or if an automatic try ran in the last minute, the page waits for the button, so an open cybere.co session never signs the person back in and a failure never loops. Sign-up still waits for the button. The default backend is unchanged.

### Move to the CyberEco hub, step 4

- **Sign in with CyberEco only, on the hub backend** (ADR 0034 §10). With `PUBLIC_JUSTSPLIT_BACKEND=hub`, `/auth/signin/` and `/auth/signup/` show one "Continue with CyberEco" button: the account lives at CyberEco, comes back through `/auth/cybereco/`, and the current user's id is the CyberEco account's. Password and profile changes are CyberEco's; JustSplit's own profile preferences stay on the device for now. The default backend is unchanged.

### Move to the CyberEco hub, step 3

- **Group links through hub invites** (ADR 0034, on `PUBLIC_JUSTSPLIT_BACKEND=hub` only). "Invite with a link" makes a hub invite: single-use and valid up to 7 days, carried as `/join/#hub=TOKEN~EXPIRES` (a hub token does not fit JustSplit's invite codes). The join page shows the link's expiry without spending it and joins under the person's profile name; the links list stays empty because the hub shows a link only once. The default backend is unchanged.

### Move to the CyberEco hub, step 2

- **Groups, expenses, settlements and events on CyberEco hub groups** (ADR 0034, behind `PUBLIC_JUSTSPLIT_BACKEND=hub`; the default stays JustSplit's own database). A `StorageAdapter` over `@cyber-eco/sdk/groups`, loaded lazily, so repos and pages are unchanged: who paid and who owes become refs in minor units, deleting writes a voided version, deleting a group leaves it, and JustSplit keeps its own ids. Rows without a group, receipts, itemized expenses, friendships and profile lookups are refused there for now. Creating a group needs the groups notice (`PUBLIC_CYBERECO_GROUPS_NOTICE_VERSION`, `PUBLIC_CYBERECO_GROUPS_NOTICE_SHA256`). The vendored `@cyber-eco/sdk` is repacked from hub `main` (its `list()` returns your member id).

### Move to the CyberEco hub, step 1

- **Connect your CyberEco account** (ADR 0033, behind `PUBLIC_CYBERECO_CONNECT`). `/profile` gains a "CyberEco account" section that signs in to the hub with `@cyber-eco/sdk` (vendored) and comes back through `/auth/cybereco/`. JustSplit's own sign-in and data are untouched; the CSP allows the hub only when the feature is on, and the SDK loads lazily.

### F10 - Invite-only beta (friends and family first)

- **F10b: the invitation UI** (ADR 0032). `/auth/signup/` reads `#invite=CODE`, previews it ("Ana invited you to
  JustSplit") and shows the account form, or says in one sentence why the invitation does not work, or, with no link,
  that JustSplit is invite-only for now and takes a code. `/invites` (account menu, Friends) makes single-use
  invitations (link shown once, Share / Copy link / Copy code, "N of 5 left", Turn off). After joining, the dashboard
  shows a one-time "You're connected with Ana" card, and `/groups/new?with=` pre-selects her. Landing, About, sign-in
  and Help say "Join with an invitation".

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
