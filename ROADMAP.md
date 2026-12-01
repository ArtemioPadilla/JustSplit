# Roadmap

## Status (2026-11-30)

JustSplit has been re-platformed from Next.js 15 + Firebase onto the
[Inceptor](https://github.com/ArtemioPadilla/inceptor) scaffold (Astro 7 +
React 19 islands + Tailwind v4 + Base UI) with **Supabase through the CyberEco
data layer** (`@cyber-eco/*`) as the backend, on the `inceptor` branch. The next
step is the cutover (plan B20): `inceptor` is merged into `main` and deployed to
Cloudflare Pages at `https://split.cybere.co` ([ADR 0009](./docs/decisions/0009-cutover-and-firebase-retirement.md),
[runbook](./docs/runbooks/cutover.md)). No user data is migrated; the Firebase
project is deleted with no rollback window (nobody used it). The full design is
the [spec](./docs/superpowers/specs/2026-09-18-inceptor-migration-design.md); the
execution order is the [plan](./docs/superpowers/plans/2026-09-18-inceptor-migration.md);
post-launch features are ranked in [`docs/planning/2026-12-feature-roadmap.md`](./docs/planning/2026-12-feature-roadmap.md).

## Tracks

| Track                            | Milestone                     | Scope                                                                                                          | Status                                           |
| -------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| **A. Workflow adoption**         | `v0.2 - Inceptor workflow`    | `CLAUDE.md`, sub-agents, checklists, CI gate, templates, AI triage, hygiene                                    | merged (#2–#13)                                  |
| **B1. Foundation on Astro**      | `v0.3`                        | scaffold graft, Supabase project + schema + RLS suite, auth, repos over `StorageAdapter`, layout, static pages | merged                                           |
| **B2. Feature islands**          | `v0.4`                        | dashboard, expenses, events, groups, friends, settlements, profile, currency, CSV                              | merged                                           |
| **B3. Cutover**                  | `v0.5`                        | parity audit, PWA, pre-launch audit, `inceptor → main`, Firebase deleted (no window)                           | B18–B21p merged; B20 cutover pending owner steps |
| **C. Upstream to Inceptor**      | `v0.6 - Upstream to Inceptor` | Supabase-via-data-layer recipe, brownfield playbook, `init.mjs --into`                                         | not started                                      |
| **C'. Upstream to cybereco-hub** | `v0.6 - JustSplit consumer`   | written consumer commitment, relational mode (`SchemaMap`), static example                                     | not started (H2 gated on the hub's C1)           |
| **D. Relationship kinds**        | `v0.7 - Relationship kinds`   | couple / household / friends / trip / project kinds, category taxonomy, conceptos, budget, recurring due list  | post-cutover                                     |

## Owner actions that gate the tracks

See [`SETUP.md`](./SETUP.md) §4: `GH_PACKAGES_TOKEN`, the Supabase project and
`SUPABASE_DB_URL`, `ANTHROPIC_API_KEY`, branch protection, the Hub deploy (gate
C1 for relational mode), and the cutover owner steps in [`docs/runbooks/cutover.md`](./docs/runbooks/cutover.md).

## Explicitly not planned

Supabase without the data layer; keeping Firebase; the `feat/nx-refactor`
monorepo branch as an input; per-group custom categories, period-close
entities, auto-generated recurring expenses (spec D9 "explicitly not built").
