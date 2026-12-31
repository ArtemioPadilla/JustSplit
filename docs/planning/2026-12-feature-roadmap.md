# JustSplit feature roadmap: Track F (proposed, 2026-12)

**Status:** in progress (updated 2026-12-09; see §0) · **Owner:** @ArtemioPadilla ·
**Specs:** `docs/superpowers/specs/2026-11-29-f*-design.md` · **Sketches:** `docs/design/sketches/`

This document ranks the next product features after the Inceptor migration (Track B) and alongside
the relationship-kinds epic (Track D, plan issues D0–D12). It is design only. No issue is filed and no
application code changes until the owner decides §6. JustSplit is **closed source** for now, so nothing
here plans open-source or community features.

## 0. Status on 2026-12-09

Shipped on `inceptor` (each through issue → TDD → `check` + `test:rls` + `test:live` → PR):

| Feature                                   | Issues / PRs                 | What is live                                                                                                                                                                  |
| ----------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 · share a settle-up summary, reminders | F1a #66, F1b #83             | Share/print/copy dialog, human-sent reminder text with a cool-down (no in-app delivery)                                                                                       |
| F9 · insights ("my share")                | F9a #67, F9b #82             | `/insights`, "Your share" on group and event pages                                                                                                                            |
| F5 · itemized expenses                    | F5a #70, F5b #84             | "By item" in the expense form, items in the detail view (ADR 0031)                                                                                                            |
| F6a · derived activity feed               | #90                          | `/activity`, dashboard card, expense History (no audit table yet)                                                                                                             |
| F10 · invite-only beta (added 2026-12-08) | F10a #95, F10b #96           | Before User Created hook, `/invites`, preview card, first-join card (ADR 0032)                                                                                                |
| F2 · invite to a group by link            | F2a #101, F2b #103, F2c #105 | Group links on `app_invites` (ADR 0023): `/join/`, Members → Invite with a link, Active links. F2d dropped (ADR 0013 already shows group history); approve mode is F2e, later |
| Domain only (no UI yet)                   | F3b #68, F4b #71             | `recurrence.ts`; the payment-method table, validators and pay links                                                                                                           |
| Follow-ups                                | B21r #86, #89, B21s          | Currency decimals, print fix, pre-launch polish                                                                                                                               |

**Next:** the B20 cutover and launch gates L1–L5 (`docs/runbooks/cutover.md`), then F4 (payment details UI) and F3
(recurring UI) as decided in §6. F6b, F7, F8 and F1c wait
for their decisions.

## 1. Method

1. **Baseline**: what ships today on the `inceptor` branch (B1–B20b): groups, events and trips, expenses with
   equal/percentage/exact splits, multi-currency with cached rates, receipt photos (Supabase Storage),
   friends by exact confirmed e-mail, a settlements ledger with suggestions (ADR 0014), dashboard charts, CSV
   export, PWA with read-only offline (ADR 0015), and RLS as the only authorization.
2. **Original intent**: `docs/requirements/*` and the feature matrix
   (`docs/JustSplit Consolidated Feature Matrix and Detailed Roadmap.markdown`).
3. **Market**: Splitwise (Free/Pro), Tricount (bunq), Settle Up, Splid. Sources are listed in §7. Facts marked
   _(unverified)_ come from a single secondary source.
4. **Constraints** that shape every design: a static site with no Edge Functions, no scheduled jobs and no server
   code that mutates business rows (spec D10); RLS-only authorization; writes need a connection and are
   never queued (ADR 0015); the ethics checklist (`.claude/checklists/ethics.md`).
5. **Scoring**: _impact_ per audience (couples, friends, households, trips, projects; 0–3 each), _effort_
   (S ≈ 1–2 issues, M ≈ 3–4, L ≈ 5+ or a definer function), and _risk_ (`risk:high` = schema/RLS change).
   Rank = impact ÷ effort, adjusted for risk and dependencies.

## 2. Competitive landscape (late 2026)

| Feature                          | Splitwise                                      | Tricount                                            | Settle Up                                    | Splid                   | **JustSplit today**                          |
| -------------------------------- | ---------------------------------------------- | --------------------------------------------------- | -------------------------------------------- | ----------------------- | -------------------------------------------- |
| Recurring expenses               | Free, auto-created, no end date                | unclear in new app _(unverified)_                   | Premium, auto-created + notification         | —                       | — (planned as D11)                           |
| Reminders                        | Manual "send reminder"                         | Shareable payment request                           | **Automatic** (called spammy _(unverified)_) | —                       | —                                            |
| Invite without account / by link | E-mail/SMS; bills before claim                 | Link, one-tap join                                  | Link/QR; browser view                        | Share code, no accounts | **No link; exact e-mail + friendship first** |
| Itemized receipts                | Pro (OCR weak)                                 | —                                                   | Photos only                                  | —                       | Photos only                                  |
| Share settle-up summary          | — _(unverified)_                               | Payment links; **export removed**                   | CSV, xlsx (Premium)                          | **PDF (free)**          | CSV only                                     |
| Insights                         | Pro charts                                     | removed, "planned"                                  | Premium charts                               | totals                  | Dashboard totals + categories                |
| Multiple payers                  | Yes                                            | not explicit                                        | Yes                                          | Yes                     | —                                            |
| Activity feed                    | Yes                                            | single list                                         | per-change notifications                     | by date                 | —                                            |
| Offline                          | Add offline, sync                              | Add offline, sync (**data loss reported Oct 2024**) | Offline + sync                               | Offline-first           | Read-only offline (ADR 0015)                 |
| Pricing pain                     | ~3–4 free expenses/day + countdown (late 2023) | Premium removed                                     | Features behind Premium                      | One-time purchase       | —                                            |

**What this says**: users actively leave Splitwise (entry limits) and Tricount (lost export). The
opening is **a trustworthy, unlimited, polite** app. Correct summaries, honest offline behaviour and
no-pressure reminders are differentiators, not just parity. Settle Up shows that "automatic
reminders" read as spam, which supports a human-sent design.

## 3. Ranked roadmap

| Rank  | Feature                                              | Spec | Impact (C/F/H/T/P) | Effort                                 | Risk                      | Schema/RLS                                                 | Why this rank                                                                                                                                            |
| ----- | ---------------------------------------------------- | ---- | ------------------ | -------------------------------------- | ------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | **Share a settle-up summary + human-sent reminders** | F1   | 3/3/3/3/2 = **14** | **S** (2 issues; +1 optional)          | low (phase 2 `risk:high`) | none (phase 2: `reminders` table)                          | Closes the last mile of every group. No backend. Beats every competitor on correctness and tone. Covers the PDF requirement via print                    |
| **2** | **Invite to a group by link**                        | F2   | 2/3/3/3/3 = **14** | **L** (4 issues, definer functions)    | **high**                  | 2 tables + 3 definer functions; **amends spec D10**        | Onboarding is the biggest friction today (up to 15 friendships for a 6-person trip). Must Have in the original docs. Ranked 2nd only for effort and risk |
| **3** | **Recurring expenses ("due to add")**                | F3   | 3/1/3/0/2 = **9**  | M (4 issues)                           | high                      | `expense_templates` table + a unique index                 | The defining household and couple need. Keeps spec D9's never-auto-create principle and fixes double-adding server-side                                  |
| 4     | "How to pay me" payment details                      | F4   | 2/3/2/3/2 = **12** | M (3 issues)                           | high                      | own-row table + definer lookup                             | Removes the IBAN/CLABE copy-paste step. No money handled, so no KYC. Pairs with F1                                                                       |
| 5     | Itemized expenses                                    | F5   | 1/3/2/2/1 = **9**  | M (2 issues)                           | low                       | **none** (overflow keys only)                              | Fair dinners and groceries. The assignment UI is the value; OCR is deferred                                                                              |
| 6     | Activity feed                                        | F6   | 2/2/2/2/3 = **11** | M (3 issues)                           | high (phase 2)            | none, then the `activity` audit table; **amends spec D10** | Trust ("who changed this?"). Phase 1 is cheap; phase 2 needs a trigger decision                                                                          |
| 7     | Expense drafts on this device                        | F7   | 0/1/0/3/0 = **4**  | M (3 issues)                           | medium                    | **none** (IndexedDB)                                       | Trips without signal. Respects ADR 0015 (not a queue); needs an addendum                                                                                 |
| 8     | Multiple payers                                      | F8   | 1/2/2/2/1 = **8**  | M–L (3 issues, 29 readers of `paidBy`) | high                      | `expenses.payers` column + policies                        | Parity. A workaround exists (two expenses), so it is not urgent                                                                                          |
| 9     | Spending insights ("my share")                       | F9   | 2/1/2/2/2 = **9**  | S–M (2 issues)                         | low                       | **none**                                                   | Useful but partly present. The value is "my share", not more charts. Grows with Track D's taxonomy                                                       |

Impact columns: **C**ouples, **F**riends, **H**ouseholds, **T**rips, **P**rojects.

F4 scores higher on raw impact than F3, but it ranks 4th: it depends on F1 for its best surface, it handles
sensitive data, and legal review is pending (§6). F6 also out-scores F3 and F5 but carries a spec D10
amendment in its useful phase.

### Candidates evaluated and how they map

| Candidate (from the brief)                   | Outcome                                                                                                             |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Recurring expenses                           | **F3**                                                                                                              |
| Payment reminders / nudges                   | **F1** (merged with summary sharing: a reminder is a summary addressed to one person; an optional in-app phase F1c) |
| Invite-by-link for people without an account | **F2** (an account is still required, per ADR 0006; placeholders are a separate decision)                           |
| Itemized receipts                            | **F5** (no OCR in v1)                                                                                               |
| Per-group settle-up summary sharing          | **F1**                                                                                                              |
| Spending insights                            | **F9**                                                                                                              |
| Multiple payers per expense                  | **F8**                                                                                                              |
| Activity feed                                | **F6**                                                                                                              |
| Offline-first queued drafts                  | **F7**, re-shaped as **device drafts, never queued**, which respects ADR 0015                                       |
| _(added)_ Payment details                    | **F4**: surfaced by the matrix's "direct payments without intermediaries" and by the evidence behind F1             |

**Not proposed**: payment processing or in-app wallets (KYC/licensing, out of character for a static app);
read-only public balance links (a bearer link to financial data; F2 §11.5); auto-created recurring rows
(spec D9); "vote to approve expenses" (Won't Have in the matrix); comments on expenses (a follow-up to F6);
OCR (F5 §11.2); anything open-source or community-facing (closed source).

## 4. Proposed sequence

```
Now ──► audit fixes (B21a–B21l, merged as #72) ── cutover gates (B20, B21, B22)
          │
Wave 1 ── F1a → F1b                    (no schema; can start right after the audit merges)
          F9a → F9b                    (no schema; small; parallel)
Wave 2 ── F2a → F2b → F2c → F2d        (risk:high; ADR 0023 first)
          F4a → F4b → F4c              (risk:high; after F1b for the share toggle)
Wave 3 ── F3a → F3b → F3c → F3d        (risk:high; decide F3 §11.1 vs Track D D9/D11 first)
          F5a → F5b                    (no schema)
Wave 4 ── F6a → (decision) F6b → F6c
          F7a → F7b → F7c              (ADR 0015 addendum first)
          F8a → F8b → F8c              (if still wanted)
Optional ─ F1c (in-app reminders), after F1b usage evidence
```

**Interaction with Track D.** Track D (kinds, taxonomy, conceptos, budgets, D11 recurring) is planned
post-cutover. F3 proposes moving recurrence (and later conceptos) onto an `expense_templates` table,
the alternative ADR 0010 already records. If accepted, D9 and D11 are re-scoped onto F3's table. If not,
F3 waits and D11 ships as planned with F3's UX. F9 and F1 read Track D's kinds and taxonomy
opportunistically and do not depend on them.

**Working-tree discipline.** Every issue above touches `src/`, so none starts until the parallel audit
session's fixes merge. Each spec was written against `inceptor` at `d5ca1a8`, and paths are re-checked when
the issue is filed. The audit fixes merged on 2026-11-29 (#72, `180bc67`); the specs were then aligned with
them: currency decimals and amount bounds (ADR 0020), settling in the debt currency (ADR 0021), admin-only
group settings and `members[]` = `member_ids` (ADR 0018), and per-user local state (ADR 0019).

### ADR numbers proposed (0009 and 0010 stay reserved by the migration plan)

Renumbered 2026-11-29: the B21a–B21l audit fixes took 0017–0022 (merged in #72), so Track F starts at 0023.

| ADR  | Topic                                                                     | Feature        |
| ---- | ------------------------------------------------------------------------- | -------------- |
| 0023 | Group invite links (definer functions; spec D10 amendment)                | F2             |
| 0024 | In-app reminders                                                          | F1c (optional) |
| 0025 | Expense templates and recurrence (and the ADR 0010 amendment if accepted) | F3             |
| 0026 | Payment methods and `find_payment_methods`                                | F4             |
| 0027 | Activity audit table and triggers (spec D10 amendment)                    | F6b            |
| 0028 | Device drafts are not writes (ADR 0015 addendum)                          | F7             |
| 0029 | Multiple payers (`expenses.payers`, ADR 0014 refinement)                  | F8             |

Numbers are assigned in merge order. If the order changes, renumber the ADR files, not the features.

## 5. Effort and impact at a glance

|                        | Low effort (S) | Medium (M)     | High (L) |
| ---------------------- | -------------- | -------------- | -------- |
| **High impact (≥ 12)** | **F1**         | F4             | **F2**   |
| **Medium (8–11)**      | F9             | F3, F5, F6, F8 |          |
| **Low (< 8)**          |                | F7             |          |

## 6. Decisions the owner must make

Each spec's §11 has the full list. These are the ones that block filing issues:

1. **F2: accept a spec D10 amendment** for `security definer` functions that add a group member on a valid
   invite token (needed for any link flow, even approve-only). Also set defaults (7 days, 10 uses, approve mode for
   couple/household), and say whether **placeholder members** stay out (ADR 0006).
2. **F3: recurrence on an `expense_templates` table now** (re-scoping Track D's D9/D11 onto it) **or wait** for
   Track D's inline conceptos. Also choose direct "Add" with Undo vs always opening the form.
3. **F6: accept an audit trigger** writing an append-only `activity` table (a second spec D10 amendment), the
   retention numbers, and scrubbing `actor_id` on account deletion.
4. **F7: accept the ADR 0015 addendum** ("a device-local draft that is never sent automatically is not a write"),
   encryption at rest, and the sign-out default.
5. **F4: ship payment details at all**, which providers, default visibility (_Only me_ proposed), and a legal
   check for displaying bank details (EU, MX).
6. **F1: in-app reminders (F1c)** yes or no; the footer text (plain vs a link to `split.cybere.co`); the
   cool-down length.
7. **F8: build multiple payers now** or keep the two-expense workaround.
8. **Sequencing**: confirm Wave 1 (F1 + F9) may start as soon as the audit-fix session merges.
9. **Housekeeping found while writing this**: `.claude/checklists/ethics.md` and `ethics.json` point to
   `docs/ETHICS.md` §risk-high-triggers, which does not exist on `inceptor`. Restore it or repoint the
   references, so centinela's tier-2 trigger list is defined.

## 7. Sources (competitor research, accessed 2026-11-29)

Splitwise: splitwise.com/pro · apps.apple.com/us/app/splitwise/id458023433 ·
splitwise.uservoice.com (recurring, end date, reminders, PayPal/Venmo, "why add friends") ·
moneycrashers.com/splitwise-review · itvoice.in (free-tier limits) · au.trustpilot.com/review/splitwise.com ·
thepaypers.com (itemize launch) · androidcentral.com (2026 review). Tricount: tricount.com/en/features ·
tricount.com/new-app · tricount.com/glossary · help.tricount.com/articles/what-happened-with-tricount-premium ·
apps.apple.com/us/app/tricount/id349866256. Settle Up: settleup.io/tips ·
apps.apple.com/us/app/settle-up-group-expenses/id737534985 · medium.com/step-up-labs (redesign).
Splid: splid.app/english · apps.apple.com/us/app/splid-split-group-bills/id991473495.
