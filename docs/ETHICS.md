# Ethics and `risk:high` review

JustSplit records money between people who know each other: partners, flatmates, friends, travel
companions, project teams. A wrong number, a nagging prompt or a leaked row damages a relationship,
not just a session. This document is the human-readable home of the review every PR goes through:

- the **8-item ethics checklist** (adopted from Inceptor in Track A, plan A2);
- the **tier rubric** that decides which items a PR must answer;
- the **`risk:high` triggers**: the kinds of change that are tier 2 and must carry a Stakeholder
  Analysis ADR in `docs/decisions/` (CLAUDE.md, "Quality bar");
- how `centinela` consumes all of the above.

**Source of truth.** `.claude/checklists/ethics.json` is canonical. `.claude/checklists/ethics.md`,
the PR template (`.github/PULL_REQUEST_TEMPLATE.md`) and this file mirror it. To change an item or a
tier, edit the JSON first, then the mirrors. If this file and the JSON ever disagree, the JSON wins
and this file is the bug.

## 8-item ethics checklist

The items follow B. J. Fogg's concerns about persuasive technology (the "Fogg concern" column). Each
PR body answers the items its tier requires under the matching `**N. …**` heading of the PR template.
"N/A — <reason>" is accepted for an item the tier does not require.

| #   | Item                                      | Required at tier | Fogg concern                | Question                                                                                                |
| --- | ----------------------------------------- | ---------------- | --------------------------- | ------------------------------------------------------------------------------------------------------- |
| 1   | Intent declared                           | 1, 2             | #1                          | What behaviour change does this PR push the user toward, and whose benefit does it serve?               |
| 2   | No deception, no coercion                 | 2                | Methods-Always-Unethical    | Does any copy, default, or affordance mislead about consequences or remove a reasonable opt-out?        |
| 3   | Asymmetric persistence justified          | —                | #3 + #4                     | If the UI nags, retries, or auto-reopens, is the user clearly in control of stopping it?                |
| 4   | Borrowed credibility honest               | —                | #2                          | Do badges, charts, or "AI-powered" labels imply more authority than the system actually has?            |
| 5   | Emotional cues reciprocal or disclosed    | —                | #5                          | Does the UI express feelings without a way for the user's emotion to alter the system?                  |
| 6   | Surveillance overt and supportive         | 2                | surveillance                | Is any telemetry visible to the user at the moment of capture, and used for help, not punishment?       |
| 7   | Vulnerable-group impact considered        | 1, 2             | Ch. 9                       | Could a child, non-native reader, anxious / low-vision / motor-impaired user be harmed by this pattern? |
| 8   | Unintended-but-predictable outcomes named | 1, 2             | Methods-Sometimes-Unethical | What is the worst-case misuse or escalation of this behavior change, and is the design resilient to it? |

What the items mean in this product, from decisions already taken (examples, not extra rules):

- **Item 2.** A settlement is shown as "Marked as paid by <name>", never "paid" (ADR 0014). Writes
  are never queued behind the person's back (ADR 0015). Budgets have no shaming states (spec D9).
- **Item 3.** Nothing is created or sent automatically: no auto-created recurring expenses
  (spec D9), no automatic reminders.
- **Item 6.** No read receipts, no click tracking. A rate-limit table that stores a uid and a time
  says so in its ADR (ADR 0013 §E).
- **Item 7.** Money between partners can be a vector of financial control. Keyboard and
  screen-reader users must be able to learn why a control is blocked (`aria-disabled` plus a visible
  sentence, ADR 0015).
- **Item 8.** Name the misuse (a payer attesting a payment that never happened, a forwarded link,
  a forged role label) and the mitigation that holds when the client is hostile: RLS, never a
  client check (CLAUDE.md rule 8).

## Tier rubric

| Tier  | When                                                                                                  | Required items |
| ----- | ----------------------------------------------------------------------------------------------------- | -------------- |
| **0** | `docs/**`, `*.md`, `*.mdx` or `tests/**` changes only                                                 | none           |
| **1** | the default for `type:feat` / `type:fix`                                                              | 1, 7, 8        |
| **2** | the PR matches any [`risk:high` trigger](#risk-high-triggers) below and carries the `risk:high` label | 1, 2, 6, 7, 8  |

A tier-2 PR additionally needs a **Stakeholder Analysis ADR** in `docs/decisions/` (a new ADR, or a
dated amendment section with its own Stakeholder Analysis table in the ADR whose decision it extends,
as plan B8b did for ADR 0004). The table lists each affected party, the impact on them and the
mitigation; see ADRs 0014 and 0015 for the expected depth.

## risk-high triggers

A change is `risk:high` (tier 2) when it does **any** of the following. The list is drawn from the
issues the migration plan (`docs/superpowers/plans/2026-09-18-inceptor-migration.md`) actually
labelled `risk:high` (B2a, B2, B2b, B2d, B4, B5a, B5b, B8b, B9, B10, B12, B13, B14a, B16, B19b,
B19c, B20a, B20, D0, D2) and from `centinela` §5.1 step 4.

### Database and authorization

1. **Adds or changes a migration** under `db/migrations/` (dbmate): a table, column, index, check
   constraint, trigger or function, including a data fix inside a migration (B2, B2d, B19b
   migration 016, B19c migration 017, D0).
2. **Adds, removes or changes an RLS policy**, a `guard_<table>()` trigger, a `grant` / `revoke`, or
   enables a table without policies. "No table without an RLS policy; no policy without a test"
   (CLAUDE.md): the same PR adds the RLS-suite cases (B2b).
3. **Adds or changes a `security definer` function** (`batch_write`, `find_profile_by_email`,
   `find_profiles_by_ids`, the rate-limit helpers, or any new one). Spec D10 enumerates the
   server-side code that may exist; a new function or trigger outside that list also needs the ADR
   that amends D10.
4. **Changes Supabase Storage**: bucket configuration, `storage.objects` policies or the object-path
   layout (B5b, ADR 0005).
5. **Changes the Realtime publication** or the `SchemaMap` / `batch_write` arms (B5a).

### Data layer, auth and session

6. **Changes anything under `src/lib/data/`**: the adapter, the SchemaMap, repos, hooks, the
   relational adapter or `storage.ts` (B5a, B8b was labelled after the fact for exactly this, B9,
   B10).
7. **Changes authentication or session handling**: `@cyber-eco/auth` wiring, the `$user` store
   bridge, `src/lib/route-guard.tsx`, sign-in / sign-up / sign-out / password flows, redirect
   allowlists (B4), or any route under `/auth`, `/settlements` or `/profile` (centinela §5.1).
8. **Changes who can see or join something**: group or event membership, friendships, participant
   pickers, invitations (B12, B13, ADR 0006, ADR 0013).

### Money

9. **Changes balance, ledger or settlement maths**, or what a settlement or expense means:
   `src/domain/ledger.ts`, `expenseCalculator`, split materialisation, rounding, currency conversion
   (B14a, D2, ADR 0014).

### Device, network and offline

10. **Adds a non-same-origin network call** (B16, the exchange-rate API, ADR 0007).
11. **Adds a `localStorage`, IndexedDB or cookie write of user input** (centinela §5.1).
12. **Changes the offline write rule**: `assertOnline()`, `useCanWrite()`, the TanStack Query
    mutation network mode, the offline-write coverage test or its exemption list (B19c, ADR 0015).

### Hosting and data lifecycle

13. **Changes where or how production is hosted or deployed**, its origin or its headers (B20a,
    ADR 0016), or **deletes or migrates user data or a backend** (B20, the cutover).

When a diff matches a trigger but the issue was not labelled, the label is added and the Stakeholder
Analysis written before merge (plan B8b is the precedent). When in doubt, label it: a tier-2 review
that turns out unnecessary costs a table; a missed one can cost someone's money or privacy.

## How centinela consumes this

`centinela` (`.claude/agents/centinela.md`) reads `.claude/checklists/ethics.json` at gate time, so a
rubric change needs no agent edit:

1. **Tier.** From the labels (`tdd-tier:strict` → 1, `risk:high` → 2), and from the diff for
   UI-affecting PRs (`src/components/**`, `src/pages/**`, `.github/ISSUE_TEMPLATE/**`): docs or tests
   only → tier 0; a UI tweak without new behaviour → tier 1; a new affordance, flow, telemetry or
   network call → tier 2.
2. **Required items.** The tier's `required_items` from the JSON.
3. **Presence check.** Greps the PR body for each required item's `**N.` heading and asserts a
   non-empty answer; "N/A" needs a justification line.
4. **Stakeholder Analysis.** If the diff matches a `risk:high` trigger above, the PR must include a
   Stakeholder Analysis ADR in `docs/decisions/`; without one, centinela returns `REJECTED` with
   `verdict_token: NEEDS_HUMAN`.
5. **Verdict.** A missing or empty required item is `REJECTED` with
   `failure_class: ETHICS_OR_UX_FAIL`, routed back to `forja` (a dark pattern needs a different fix
   than a broken build).

## References

- `.claude/checklists/ethics.json` (canonical), `.claude/checklists/ethics.md` (mirror),
  `.github/PULL_REQUEST_TEMPLATE.md`
- `.claude/agents/centinela.md` §5.1 (ethics and UX gate)
- `docs/decisions/TEMPLATE.md`; Stakeholder Analysis examples: ADR 0014, ADR 0015
- Inceptor, the scaffold `.claude/checklists/` was copied from in plan A2 (`docs/PRINCIPLES.md`):
  <https://github.com/ArtemioPadilla/inceptor>
- B. J. Fogg, _Persuasive Technology_ (2003), ch. 9 "The Ethics of Persuasive Technology"
