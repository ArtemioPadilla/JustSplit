# 0025 — Recurring expenses live on an `expense_templates` table; a unique index stops double-adding

## Status

`Proposed`, awaiting owner decision. `risk:high` (plan issue F3a, Track F). If accepted, it amends
the recurrence design of spec D9 and plan issues D9/D11, and fixes what ADR 0010 must record (see
"Supersedes"). Nothing here is implemented.

Open questions (spec F3 §11), none resolved:

1. **Table vs Track D inline conceptos**: adopt `expense_templates` now and let Track D's conceptos
   use it (the spec's recommendation), or wait for D9/D11 as planned.
2. **Direct "Add" with Undo** for fully specified items (recommended) vs always opening the form.
3. **Who may delete a template**: any member (recommended, "no single controller") or creator +
   admins.
4. **Lookback window**: 3 periods.

Date: 2026-11-29

## Context

Couples and households pay the same bills every month and re-type each one. Spec D9 already decided
the principle for recurring expenses: a client-computed "due to add" list, **never auto-created**
(no server job, read-only staging, no phantom financial records). It placed recurrence on a
concepto (`Concept.recurrence` inside `expense_groups.extra.concepts`, an inline array written by
partial patches) and accepted last-writer-wins on that array, recording a `group_concepts` table
(one row per concepto) in ADR 0010 as the alternative "if concurrent edits prove to matter". Plan
issue D11 schedules recurrence after D1–D9.

Two problems with the inline design for recurrence specifically: a client-only due list cannot stop
two partners adding the same month's rent at once, and recurrence does not need Track D's kinds, so
waiting for D1–D9 delays the most-requested household behaviour.

ADR 0010 (`0010-relationship-kinds-and-conceptos`) is pre-assigned to plan issue D1 and **not yet
written**.

## Decision

### 1. `expense_templates` table (one migration under `db/migrations/`)

Columns: `id`, `group_id` (not null, cascade with the group), `description` (1–120 characters),
`amount numeric(14,2)` (null means "amount varies"; otherwise > 0), `currency char(3)`, `category`,
`paid_by`, `split_type` (`equal` | `percentage` | `exact`), `splits` (jsonb array), `recurrence`
(jsonb object: `freq` weekly/monthly/yearly, `interval` 1–12, optional `byMonthDay` 1–31 or −1,
optional `byWeekday` 0–6, `start`, optional `until` or `count` 1–120), `paused`, `skipped text[]`
(period keys), `created_by`, `extra`, timestamps. Indexed on `group_id`. The template carries the
`expenses` constraints of ADR 0018 that an expense written from it must meet: `splits` at most 200
numbers `>= 0` and, when `amount` is set, `expense_splits_valid(splits, amount)`; the amount is at most
`MAX_AMOUNT` and in the currency's unit (ADR 0020). Member-wide edits differ from ADR 0018's admin-only
group settings; open question 3 decides whether templates follow.

**No `member_ids` column.** A template is group-owned configuration, not money, so visibility
follows the group's **current** membership (a new member sees the group's recurring items at once),
the shape ADR 0010's `group_concepts` alternative describes.

### 2. RLS (`g` = the `expense_groups` row with `g.id = group_id`)

| Command | Policy                                                                                                                                             |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| select  | the caller is in `g.member_ids`                                                                                                                    |
| insert  | `created_by = uid` ∧ caller in `g.member_ids` ∧ `paid_by` in `g.member_ids` ∧ every `splits[].userId` in `g.member_ids`                            |
| update  | `using`: member of the group; `with check`: as insert minus `created_by`; `guard_expense_templates` rejects a change to `created_by` or `group_id` |
| delete  | member of the group (question 3 may narrow it to creator + admins)                                                                                 |

The table joins the Realtime publication; SchemaMap entry and `batch_write` arm (arms are pinned to
`Object.keys(schemaMap)`, B5a test). A member who later leaves stays in old templates' `splits`; the
due list flags the item, and the expense insert policy rejects it anyway. RLS stays the authority.

### 3. No double-adding: overflow keys plus a unique index

An expense written from a template carries two overflow keys, `templateId` and `period`
(`'2026-12'` monthly, `'2026-W49'` weekly, `'2026'` yearly), flat top-level fields the SchemaMap
routes into `extra` (CLAUDE.md rule 10). The migration adds:

```sql
create unique index expenses_template_period_uniq
  on public.expenses ((extra->>'templateId'), (extra->>'period'))
  where extra ? 'templateId';
```

This is an **index, not a policy or a check constraint**, so ADR 0002's "no policy and no check
constraint inspects `extra`" still holds; it is recorded as an amendment to ADR 0002's list so a later
migration is not surprised. A concurrent second "Add" fails with `23505` and the island shows "Already
added by Sam." The plan's conditional D0 migration path is the model for this file.

`skipped` is appended by a member-wide update (last-writer-wins on that array, the risk spec D9
already accepted for conceptos); the worst case is an item that shows as due again.

### 4. Due computation stays client-side

`src/domain/recurrence.ts` (`occurrences`, `periodKey`, `dueItems`, `describeRecurrence`, `toICS`)
computes, from cached templates and expenses, the periods due on or before today that have no
expense with `(templateId, period)` and are not skipped, looking back at most 3 periods. Month ends
clamp to the last day; dates are `YYYY-MM-DD` strings in the viewer's local date; the occurrence date
becomes the expense `date`. **Nothing is ever auto-created**: an expense is written only when a person
presses Add (or confirms "Add selected"); "Add to calendar" downloads a client-generated `.ics` with no
ids. Every writer in `repos/templates.ts` starts with `assertOnline()` ([ADR 0015](./0015-writes-require-a-connection.md)).

### 5. Relation to Track D (the amendment, if question 1 is answered "table now")

- D11's principle is kept verbatim: client-computed due list, nothing auto-created, no server job.
- Recurrence moves from `Concept.recurrence` in `expense_groups.extra.concepts` to rows of
  `expense_templates`. Track D's D9 conceptos become `expense_templates` rows with `recurrence`
  nullable (made nullable in that issue), and `expenses.conceptId` becomes `templateId`.
- ADR 0010, when written in D1, records the table as **chosen** rather than as the recorded
  alternative. The lost-update risk D9 accepted then remains only for `skipped`.

If question 1 is answered "wait", F3 waits for D9 and D11 ships as planned; the UX, the domain module
and the unique index (on `conceptId` instead) still apply, and this ADR is withdrawn or rewritten.

## Alternatives considered

1. **Wait for Track D's inline conceptos (D9/D11).** Keeps the plan's sequence; delays recurrence
   behind D1–D9 and keeps last-writer-wins on the whole concepts array. Open question 1.
2. **Auto-create recurring expenses** (as two competitors do). Rejected by spec D9: phantom financial
   records nobody confirmed, no server to run them, and page-mount writes break read-only staging.
3. **A `member_ids` snapshot on templates.** Rejected: a template is configuration; a new member
   should see the household's recurring bills.
4. **Client-only double-add protection.** Rejected: two devices cannot coordinate without the
   database; the unique index is the only server-enforced answer.

## Consequences

**Positive** — recurring bills set up once; double-adding is impossible server-side; no automatic
records; Track D's conceptos get an append-safe home.

**Negative** — a new table and policy set; the first index on an `extra` expression; the D9/D11
sequence changes if accepted; `skipped` can still lose a concurrent update.

**Neutral** — templates follow current membership while expenses keep their write-time
`member_ids` (spec D9), so a new member can see a template before they can see the past expenses it
produced.

## Stakeholder Analysis

| Stakeholder                            | Impact                                                                   | Mitigation                                                                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| The payer on a template                | Expenses naming them as payer are written when any member presses Add.   | Add writes exactly what the row shows; 10-second Undo; "Add selected" confirms the list first; created by and payer are visible. |
| Other group members                    | See and can edit, skip or (per question 3) delete every template.        | `created_by` shown ("Set up by Sam"); RLS limits payer and splits to members; nothing is added without a tap.                    |
| A member who left the group            | Remains in old templates' `splits`.                                      | The due list flags the item; the expense insert policy rejects it until edited.                                                  |
| A new member                           | Sees the group's templates immediately but not older expenses (spec D9). | Templates are configuration; past expenses still follow the re-share action.                                                     |
| A person in a controlling relationship | A recurring "allowance" or rent split could be imposed.                  | Every member can see, edit and skip any template; no single controller (question 3 trades this off).                             |
| Track D (D9/D11)                       | Re-scoped onto this table if accepted.                                   | Section 5; ADR 0010 written accordingly in D1.                                                                                   |

## Supersedes

None. **Amends**, if open question 1 is answered "table now": spec D9's "Recurring" item (recurrence
on `expense_templates` rows instead of `Concept.recurrence` in `extra.concepts`) and the scope of plan
issues D9 and D11; and **pre-empts ADR 0010**, which is reserved for plan D1 and not yet written: 0010
must record the table as chosen, not as the alternative. Adds the `expenses_template_period_uniq`
index to [ADR 0002](./0002-canonical-schema-and-rls.md)'s list of what reads `extra` (an index, not a
policy or check).

## References

- Spec F3: [`../superpowers/specs/2026-11-29-f3-recurring-expenses-design.md`](../superpowers/specs/2026-11-29-f3-recurring-expenses-design.md)
  (§4 data model and RLS, §4.4 relation to Track D, §11). The spec and the roadmap land on `inceptor`
  with PR #58; until it merges, these links resolve only on branch `docs/feature-specs-2026-12`.
- Roadmap: `docs/planning/2026-12-feature-roadmap.md` §4 ("Interaction with Track D"), §6 item 2
- Spec D9, D10: `docs/superpowers/specs/2026-09-18-inceptor-migration-design.md`
- Plan D0, D9, D11: `docs/superpowers/plans/2026-09-18-inceptor-migration.md`
- [ADR 0002](./0002-canonical-schema-and-rls.md), [ADR 0015](./0015-writes-require-a-connection.md)
- Issue #65
