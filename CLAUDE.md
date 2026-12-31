# JustSplit — Claude Code Context

## Repository purpose

Fair expense splitting made simple: track, divide and settle shared expenses
for couples, friends, households, trips and projects. Every change ships as:
GitHub issue → Claude triages → PR → merge → deploy (Issue-Driven Development,
adopted from **Inceptor**).

## CI budget (read `AGENTS.md`)

Actions minutes are money. Read the **CI budget** section of `AGENTS.md`
before pushing: validate locally (`npm run check`), push once per ready PR,
do not "update branch" without a conflict, and ask before anything that
triggers more than ~10 CI runs. Docs-only PRs skip the heavy steps through the
`Changes gate`; runbook: `docs/runbooks/ci-cost.md`.

## Migration status — read this first

The re-platform (ADR 0001) is complete up to the cutover. The canonical documents are:

- **Spec**: `docs/superpowers/specs/2026-09-18-inceptor-migration-design.md`
  (decisions D1–D10)
- **Plan**: `docs/superpowers/plans/2026-09-18-inceptor-migration.md`
  (issues `A1`…`A6`, `B1`…`B22`, `C1`…`C3`, `H1`…`H3`, `D0`…`D12`, Track F)
- **Cutover**: [ADR 0009](docs/decisions/0009-cutover-and-firebase-retirement.md),
  `docs/runbooks/cutover.md`, `node scripts/cutover/preflight.mjs`

This tree is the Astro app. It lives on the `inceptor` branch until the B20
cutover merges it into `main` (a merge commit; the last Next.js commit is tagged
`next-final` and is the only place the old tree survives). From the cutover on,
`main` is this tree, is protected (PR + `Build & Check` + `RLS & contract`) and
is the production branch of Cloudflare Pages; `inceptor` is deleted in B22.

|             | This tree                                                                                           |
| ----------- | --------------------------------------------------------------------------------------------------- |
| Framework   | Astro 7 `output: 'static'` + React 19 islands                                                       |
| Styling     | Tailwind v4 (`@tailwindcss/vite`) + shadcn on Base UI                                               |
| Data / auth | Supabase via `@cyber-eco/types` / `auth` / `supabase` behind `src/lib/data/`                        |
| State       | Nano Stores (session, prefs, toasts) + TanStack Query (data)                                        |
| Tests       | Vitest + Testing Library; RLS suite against `supabase start`                                        |
| Hosting     | Cloudflare Pages at `split.cybere.co` via `deploy.yml` (ADR 0016; superseded GitHub Pages, spec D2) |

Firebase (Auth, Firestore, Hosting, project `justsplit-eef51`) is retired: it is
deleted with no export or rollback window (ADR 0009) and no Firebase file is left
in the repo. If you ever see `next.config.js`, you are on the `next-final` tag:
make no changes there.

## File organization

`src/pages/` (Astro shells, one route island each),
`src/components/{islands,ui,common,features}/`, `src/stores/`,
`src/lib/data/{client,adapter,schema-map,repos,hooks}/`, `src/schemas/`,
`src/domain/`, `db/migrations/` (dbmate), `docs/decisions/` (ADRs),
`docs/runbooks/`.

## Commands

| Command                                       | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                                 | dev server (port 4321)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `npm run check`                               | **the umbrella gate**: `astro check` + type-check + Vitest + ESLint + `format:check` (Prettier) + pragma check, then the production build and the `dist/` checks (`check:dist`, `check:auth-bundle`, `check:charts-bundle`, `check:budgets`) (`ship.sh`, `centinela`, `ci.yml` call it)                                                                                                                                                                                                                                                              |
| `npm run check:budgets`                       | the page-size budget gate (part of `check`): statically loaded gzipped JS per built page against `performance-budgets.json`. **Never raise a budget to absorb a regression**; `node scripts/check-budgets.mjs --report` prints the measurement (`SETUP.md`, "Performance budgets")                                                                                                                                                                                                                                                                   |
| `npm run test`                                | Vitest                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `npm run type-check`                          | `tsc --noEmit`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `npm run format`                              | Prettier                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `npm run db:start` / `db:migrate` / `db:seed` | local Supabase stack + dbmate migrations + seed (`SETUP.md` §1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `npm run test:rls`                            | the RLS suite against the local stack (its own CI job; never part of `check`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `npm run check:a11y`                          | axe-core smoke plus the accessibility-tree invariants (`scripts/lib/aria-invariants.mjs`, B19d) against a production build (`dist/`, own CI step; never part of `check` — needs a real browser, see `scripts/axe-smoke.mjs`)                                                                                                                                                                                                                                                                                                                         |
| `npm run check:offline`                       | offline shell smoke: builds at the production base `/` into `dist-offline/` (`OFFLINE_SMOKE_BASE=/JustSplit` for a subpath), lets the service worker install in Chromium, goes offline and asserts `/expenses/abc` gets the 404 shell, `/settlements/?event=x` and `/auth/callback/?code=x` their own pages, Supabase paths untouched (own CI step after `check:a11y`; never part of `check` — needs a real browser, see `scripts/offline-smoke.mjs`)                                                                                                |
| `npm run perf`                                | Lighthouse CI against the live staging URLs (`lhci collect && lhci assert`, `.lighthouserc.json`; by hand for B18, never in CI)                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `npm run test:live`                           | live end-to-end smoke: builds the site against `supabase start`, signs in through the real form, walks the critical flows (asserting DB state) and runs axe + the 375px overflow check + the accessibility-tree invariants on every signed-in page state, with every flow's live-region announcements asserted and double announcements failing the run (B19d; own CI step in the `RLS & contract` job, after the suites that need the same stack; never part of `check` — needs Docker, the stack and a real browser, see `scripts/live-smoke.mjs`) |
| `npm run doctor`                              | preflight: node ≥ 22.23.4, gh auth, clean tree, branch naming, config present                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `npm run monday`                              | open PRs, recent merges, top issues, local branches                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `npm run ship`                                | `check` → push → open PR (refuses from `main` or a dirty tree)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

Slash commands `/doctor`, `/monday`, `/ship` wrap these (`.claude/commands/`).

## Conventions

- **Branch naming**: `phase-N/issue-<id>-short-slug` (e.g.
  `phase-0/issue-A3a-runnable-gate`); until the B20 cutover merges, PRs target
  the long-lived `inceptor` branch; after it, every PR targets `main`.
- **Commits**: Conventional Commits + issue ref (`feat(islands): add
ExpenseListIsland (#21)`); TDD trailers `Tdd-Red: <sha>` /
  `Tdd-Red-Verified: inline` on `tdd-tier:strict` issues.
- **PR title** = issue title; body includes `Closes #N` and the tiered ethics
  items from `.claude/checklists/ethics.md`.
- **Labels**: `phase-0`…`phase-4`, `type:chore|feat|docs`, `track:workflow`,
  `track:stack`, `risk:high`, `tdd-tier:strict|smoke|exempt`, `ai-approved`.
- **ADRs**: every irreversible decision is a file in `docs/decisions/`
  (template there). Numbering is sequential; the plan pre-assigns 0001–0011.

## Workflow: orchestration + sub-agents

The main Claude Code session is the orchestrator. Three sub-agents live under
`.claude/agents/`:

- **prometeo** — reads the plan and decomposes a track, milestone or issue
  into an ordered, dependency-aware execution plan. Writes no code.
- **forja** — implements one issue on its branch with atomic commits. Does
  not validate or open PRs.
- **centinela** — runs `npm run check`, the forbidden-import scan (changed
  files only until B1), the TDD trailer check and the ethics gate; returns
  `APPROVED` or `REJECTED` with a routing token (`RETRY_FORJA`,
  `NEEDS_HUMAN`, `BLOCKED_UPSTREAM`).

Kickoff is a plain request: "Land B5a from the migration plan — PR open
against `inceptor` (`main` after the cutover), centinela APPROVED, branch named per the plan."
Track A issues up to A3a are run by the main session directly (the gate is
not runnable before A3a).

## Critical warnings — read before touching code

Inceptor's stack rules apply to every file written for the target tree (and
are enforced by `centinela` from B1 on the whole tree):

1. ❌ **NEVER install `@astrojs/tailwind`** — Tailwind v4 goes through
   `@tailwindcss/vite`.
2. ❌ **NEVER use React Context for state shared between islands** — partial
   hydration breaks it. Use Nano Stores. (The Next tree's `src/context/*` was
   deleted in B1.)
3. ❌ **NEVER wrap the whole app in one `client:load` island.** One route
   island per page, `client:only="react"` with a fallback skeleton for
   authenticated pages.
4. ❌ **NEVER mix Radix and Base UI** in one component; prefer Base UI.
5. ❌ **NEVER import `@tremor/react`**; copy Tremor Raw.
6. ❌ **NEVER import `framer-motion`**; use `motion/react`.

Data-layer rules (spec D3, D10; from `cybereco-hub/docs/design/`):

7. ❌ **NEVER query `@supabase/supabase-js` directly from islands or stores.**
   Data goes through `src/lib/data/repos/*` over the `StorageAdapter`
   interface from `@cyber-eco/types`; the adapter is injected once in
   `src/lib/data/adapter.ts`.
8. ❌ **NEVER rely on client-side permission checks.** The client runs
   `permissions: { enabled: false }`; Postgres RLS is the only authorization.
   Every table the adapter touches has `ENABLE ROW LEVEL SECURITY` + policies,
   and the B2b suite proves member / non-member / anonymous outcomes.
9. ❌ **NEVER use document mode (`public.documents`) for shared data** — its
   RLS is owner-only, so every group row would be readable by every user.
   Relational mode via the SchemaMap, always.
10. ❌ **NEVER add a field named `extra` to a document.** JustSplit-only fields
    are flat top-level fields; the SchemaMap routes them into the `extra`
    overflow column. The app never sees the column.

11. ❌ **NEVER write while offline, and never queue a write silently** (ADR 0015).
    Every data-layer writer starts with `assertOnline()` (`src/lib/offline-write.ts`),
    and every write control reads `useCanWrite()` (`aria-disabled` plus the visible
    offline sentence). `src/tests/offline-write-coverage.test.ts` fails if a new
    writer or write surface skips either.

The machine-readable list of banned imports is
`.claude/checklists/forbidden-imports.json` (enforced whole-tree by `centinela`
and `src/tests/forbidden-imports.test.ts` since B1).

## Auth gating rules

`src/lib/route-guard.tsx` (from Inceptor) is the only gating module in the
target tree: `<RouteGuard>`, `hasRole()`, `hasFlag()`.

- Permission checks are explicit allowlists / `=== true`, never `!== false`.
- Identity comes from the auth session (`@cyber-eco/auth` `<AuthProvider>` →
  the `$user` Nano Store), never from props, query params or the
  user-writable `profiles` row. `toGuardUser()` grants `roles: ['user']` from
  the session only.
- Deny by default: no user, unknown role or missing flag ⇒ blocked. The guard
  is UX; RLS is the enforcement.

## Quality bar

- Every PR passes `npm run check`; from B2b also the RLS/contract suite.
- New reusable widgets appear in `/showcase` (from B1).
- `risk:high` issues carry a Stakeholder Analysis ADR in `docs/decisions/`.
- No table without an RLS policy; no policy without a test.

## References

- Inceptor: <https://github.com/ArtemioPadilla/inceptor> (scaffold, agents,
  `docs/PRINCIPLES.md`, `docs/COMPONENTS.md`, recipes)
- CyberEco data layer: `cyber-eco/cybereco-hub` — `docs/adr/ADR-007`,
  `ADR-008`, `docs/design/permissions-rls-doctrine.md`,
  `docs/design/schema-map-strategy.md`, `docs/design/storage-adapter-contract.md`
- Product docs: `docs/requirements/`, `docs/design/`, `docs/planning/` (the
  pre-migration product documentation; the roadmap file is updated in A6)
