# F3 — Recurring expenses as a "due to add" list — Design spec

**Status:** proposed (2026-11-29) · **Owner:** @ArtemioPadilla · **Roadmap:** `docs/planning/2026-12-feature-roadmap.md` (rank **3 of 9**) · **Track:** F (issue ids `F3a`…) · **Sketches:** `docs/design/sketches/f3-recurring/` · **Relates to:** spec D9 "Recurring" and plan issue D11 (this spec refines them; §4.4)

> Design only; no application code changed.

## 1. Problem and evidence

Couples and households pay the same bills every month: rent, electricity, internet, streaming,
cleaning. In JustSplit each one is re-typed from scratch, with the same split, payer, category and
currency. People forget one, the month's balance is wrong, and the "who paid the internet?"
conversation the app exists to prevent happens anyway.

- **Original product docs.** The feature matrix lists "Recurring expenses: create expenses that
  repeat on a schedule" (Could Have, Planned). Spec D9 already decided the principle: a client-computed
  "due list", **never auto-created**. Plan issue D11 schedules it after conceptos (D9) and Track D's
  kinds.
- **Competitors** (roadmap §2). Splitwise: recurring on free, auto-created, with an optional e-mail
  to all members a few days before; users ask for an **end date**, which it lacks. Settle Up:
  Premium, auto-created, with a notification to everyone. Tricount: unclear in the new app. Splid: none.
  **Both implementations auto-create financial records nobody confirmed.** That is exactly what spec D9
  rejects, for good reasons (phantom records, no server, read-only staging).
- **Why now and not after Track D.** D11 depends on D1–D9 (kinds, taxonomy, conceptos inline in the
  group's `extra`, last-writer-wins). Recurring bills are the single most-requested household
  behaviour and do not need kinds. This spec proposes shipping recurrence on its own table, which
  is the `group_concepts` alternative ADR 0010 already records, so Track D's conceptos can later sit
  on the same rows instead of an inline array (§4.4, §11.1).

## 2. User stories

1. As a **couple**, I want to set up "Rent, 1,200 EUR, 1st of each month, paid by me, split 50/50"
   once, and each month see it in a "due to add" list I confirm with one tap.
2. As a **household** member, I want variable bills ("Electricity, monthly, amount varies") to
   appear as due with the amount empty, so I type only the number.
3. As a **flatmate**, I want an end date ("until the lease ends, 31 Aug 2027") and a pause.
4. As **any member**, I don't want the same month's rent added twice when my partner and I both tap
   it.
5. As a **busy person**, I want a calendar reminder on my own phone, without JustSplit sending me
   notifications.
6. As a **group member**, I want to see and edit the group's recurring items, and see who created
   each.
7. As a person **catching up after a holiday**, I want "Add all 3 due" with a review step, not one
   at a time.

## 3. UX flow

### 3.1 Where

- **Group detail → Recurring tab** (or section before Track D's tabs exist): the list of templates,
  each showing its next due date, "Paused" or "Ends 31 Aug 2027", and **Edit**.
- **Dashboard → "Due to add" card**, above Recent expenses, only when something is due in any group the
  viewer belongs to. The group detail also shows the card at the top for its own items.
- **Expense form**: "Repeat this expense…" disclosure under the date (create mode only). Saving
  creates the expense **and** the template in one `batchWrite`.

### 3.2 Due-to-add card

```
Due to add · Home
☐ Rent            1,200.00 EUR · due 1 Dec · you pay · 50/50      [Add]
☐ Internet           39.90 EUR · due 3 Dec · Sam pays · 50/50      [Add]
☐ Electricity     amount varies · due 5 Dec                       [Enter amount]
                                         [Add selected (2)]   [Skip this month ▾]
```

- **Add** opens nothing: it writes the expense straight away from the template, with a 10-second
  **Undo** toast (delete), because the person explicitly pressed a button on a fully-specified row.
  Variable-amount rows open the expense form pre-filled (amount focused).
- **Add selected (n)** opens a confirmation listing exactly what will be written (description,
  amount, payer, split, date), then writes them in one `batchWrite`.
- **Skip this month** records a skip, so the item stops being due for that period (§4.2).
- Each written expense carries `templateId` and `period`, which take it off the list for every member
  (Realtime refetch).

### 3.3 Template editor (sheet at 375px, dialog at 1280px)

Fields: description, amount (or "Amount varies"), currency, category, payer, split (same
`ExpenseSplitter` as the expense form), **repeats** (every N weeks / months / years, day of month
with "last day" option, or weekday for weekly), **starts**, **ends** (never / on a date / after N
times), **paused** switch. There is a live sentence preview: "Every month on the 1st, from 1 Jan 2027 until
31 Aug 2027 (8 times)." Below it: "Next 3: 1 Jan, 1 Feb, 1 Mar."

### 3.4 Add to my calendar (no server, no notifications)

**Add to calendar** downloads an `.ics` with one `VEVENT` + `RRULE` mirroring the recurrence
(`text/calendar`, generated client-side). The event's description says "Add Rent in JustSplit". The
person's own calendar reminds them, under their own notification settings. It works offline. The file
contains no ids and no link with ids, only the description, amount and the plain text "JustSplit".

## 4. Data model and RLS

### 4.1 `expense_templates` table (`risk:high`)

```sql
create table public.expense_templates (
  id            text          primary key,
  group_id      text          not null references public.expense_groups (id) on delete cascade,
  description   text          not null check (char_length(description) between 1 and 120),
  amount        numeric(14,2) check (amount is null or amount > 0),  -- null = amount varies
  currency      char(3)       not null,
  category      text,
  paid_by       text          not null,
  split_type    text          not null check (split_type in ('equal', 'percentage', 'exact')),
  splits        jsonb         not null check (jsonb_typeof(splits) = 'array'),
  recurrence    jsonb         not null check (jsonb_typeof(recurrence) = 'object'),
  -- { freq: 'weekly'|'monthly'|'yearly', interval: 1..12, byMonthDay?: 1..31|-1, byWeekday?: 0..6,
  --   start: 'YYYY-MM-DD', until?: 'YYYY-MM-DD', count?: 1..120 }
  paused        boolean       not null default false,
  skipped       text[]        not null default '{}',              -- period keys, e.g. '2026-12'
  created_by    text          not null,
  extra         jsonb         not null default '{}'::jsonb,       -- Track D: conceptId-compatible fields
  created_at    timestamptz   not null default now(),
  updated_at    timestamptz   not null default now()
);
create index expense_templates_group_id_idx on public.expense_templates (group_id);
```

**Aligned with B21a/B21c (ADR 0018, ADR 0020).** An expense written from a template meets the `expenses`
constraints, so the template carries the same ones: `splits` at most 200 entries, numbers `>= 0`, and, when
`amount` is set, `expense_splits_valid(splits, amount)`; the amount is at most `MAX_AMOUNT` (the
`numeric(14,2)` bound) and in the currency's unit (whole JPY/KRW, checked in the form with `decimalsFor`). The
template's `currency` should be the group's, which is frozen once the group has rows. Templates stay
member-editable although B21a made group *settings* admin-only; §11.3 decides whether templates follow.

**No `member_ids` column. The policies use the group.** Templates are always group-owned, and a template
row is configuration rather than money, so visibility follows the **current** group membership instead of a
write-time snapshot. A new member sees the group's recurring items immediately. This is the shape ADR 0010
records for `group_concepts`.

| Command | Policy (`g` = `expense_groups` row with `g.id = group_id`) |
|---|---|
| select | `exists (… uid = any(g.member_ids))` |
| insert | `created_by = uid` ∧ `exists (… uid = any(g.member_ids) ∧ paid_by = any(g.member_ids) ∧ every splits[].userId ∈ g.member_ids)` |
| update | `using`: member of the group; `with check`: same as insert minus `created_by`; `guard_expense_templates` rejects a change to `created_by` or `group_id` |
| delete | member of the group (any member can remove a shared bill; owner decision §11.3: creator + admins only) |

Members who later leave the group remain in old templates' `splits`. The due list flags the item
"Sam is no longer in the group, edit before adding", and the expense insert would reject it anyway
(the `splits[].userId ∈ member_ids` check). RLS stays the authority and the UI only explains it.

Realtime: added to the publication. SchemaMap entry and `batch_write` arm: the arms are pinned to
`Object.keys(schemaMap)` (B5a test).

### 4.2 Linking an expense to a period: no double-adding

Each expense written from a template carries two **overflow** keys (spec D10: flat top-level fields
routed into `extra`; the app never names `extra`): `templateId` and `period` (`'2026-12'` monthly,
`'2026-W49'` weekly, `'2026'` yearly; computed by `src/domain/recurrence.ts`).

```sql
create unique index expenses_template_period_uniq
  on public.expenses ((extra->>'templateId'), (extra->>'period'))
  where extra ? 'templateId';
```

This is an **index, not a policy or a check constraint**. ADR 0002's "no policy inspects `extra`, no
check enumerates its keys" still holds. If two partners tap **Add** at once, the second insert fails
with `23505`, and the island refetches and shows "Already added by Sam." That is the server-enforced
answer to story 4, which a client-only due list cannot give. (Plan issue D0's conditional-migration path is the
model for this file.)

`skipped` is a column on the template, appended with a member-wide update (last-writer-wins on the
array, the same risk D9 accepted for conceptos). Two members skipping different months at once
could lose one skip; the worst case is an item that shows as due again, which is harmless and visible.

### 4.3 Due computation (pure, client-side)

`src/domain/recurrence.ts`: `occurrences(recurrence, from, to)`, `periodKey(recurrence, date)`,
`dueItems(templates, expenses, today, lookbackPeriods = 3)` returns, per template, the periods
whose occurrence date ≤ today that have no expense with `(templateId, period)` and are not in `skipped`.
It covers at most 3 periods back, so a paused-then-resumed rent does not dump a year of debt. Month-end rules:
`byMonthDay: 31` in February ⇒ last day; `-1` ⇒ always last day. Time zone is the viewer's local
date. The occurrence date becomes the expense `date`, so a late "Add" still books December's rent in
December.

### 4.4 Relation to Track D (spec D9, plan D9/D11)

- **D11's principle is kept verbatim**: client-computed due list, nothing auto-created, no server job.
- **What changes**: recurrence moves from `Concept.recurrence` inside `expense_groups.extra.concepts`
  to rows of `expense_templates`. If the owner accepts (§11.1), Track D's D9 conceptos become
  `expense_templates` rows with `recurrence = null` allowed (recurrence made nullable in that issue),
  `expenses.conceptId` becomes `templateId`, and ADR 0010 records the table as chosen instead of
  "recorded alternative". The lost-update problem D9 accepted goes away for everything except the
  `skipped` array.
- If the owner rejects, F3 waits for D9, and D11 ships as planned. This spec's UX, domain module and
  unique index still apply (the index works on `conceptId` the same way).

## 5. Offline behaviour

- The due list is computed from cached templates and expenses, so it renders offline. **Add**, **Add
  selected**, **Skip**, the editor's Save and Delete are writes: `aria-disabled` plus the shared sentence,
  and `assertOnline()` in `repos/templates.ts`. Nothing is queued (ADR 0015).
- **Add to calendar** works offline (a local file).
- After reconnecting, the list re-derives from fresh data, so an item a partner added meanwhile
  disappears without any conflict UI.

## 6. Accessibility

- The due card is a `<section>` with heading "Due to add". Each row is a list item whose checkbox label
  reads the full sentence ("Rent, 1,200.00 euros, due 1 December, you pay, split equally"), so
  selection makes sense out of context.
- **Add** buttons: "Add Rent for December". The Undo toast is announced politely once and stays for 10 s
  (paused on hover/focus, WCAG 2.2.1). Undo is reachable by keyboard from the toast region.
- The recurrence editor uses native-feeling `select`s and `radio-group`s with labels. The live sentence
  preview is `aria-live="polite"` with debouncing, so it does not chatter while typing.
- Dates are written out ("1 Dec"), never colour-only states. "Overdue" is not a word the UI uses (§7).
- 375px: rows wrap to two lines with the action button right-aligned and ≥ 44 px targets.

## 7. Ethics review

| # | Item | Answer |
|---|---|---|
| 1 | Intent | Fewer forgotten bills, fairer monthly balances, less admin for couples and households. |
| 2 | No deception | Nothing is ever recorded without a person's tap. "Add" says exactly what it writes, and Undo exists. No "overdue", red badges or streaks: a bill not added yet is "due to add", a neutral to-do. |
| 3 | Asymmetric persistence | The card appears only when something is due and disappears when handled. Skip is one tap. Pause and end date are first-class. There are no push or e-mail reminders at all, and calendar reminders are under the user's own control. |
| 4 | Borrowed credibility | The due date is the user's schedule, not a "deadline". |
| 5 | Emotional cues | None. |
| 6 | Surveillance | `created_by` on templates is shown ("Set up by Sam"). Nothing about when people add or skip is tracked or shown beyond the normal expense rows. |
| 7 | Vulnerable groups | In a financially controlling relationship a recurring "allowance" or rent split could be imposed. Every member can see, edit and skip any template, so no member controls it alone (§11.3 asks whether delete should be restricted, which trades this off). |
| 8 | Unintended outcomes | *Phantom debt after a long pause*: the 3-period lookback and the "since" sentence. *A member left but remains in the split*: flagged, and the insert is rejected by RLS. *Double add*: the unique index. |

Tier 2 for F3a (`risk:high`, new table); tier 1 for the rest.

## 8. Risks

| Risk | Mitigation |
|---|---|
| Date arithmetic bugs (month ends, DST, leap years) | `tdd-tier:strict` with a table of cases; dates as `YYYY-MM-DD` strings only (the `dates.ts` conventions) |
| Disagreement with Track D's plan | §4.4 and §11.1: an explicit decision before F3a, and ADR 0010 updated accordingly |
| A unique index on an `extra` expression surprises a later migration | Documented in ADR 0002's amendment list; the B2b suite has a case for it |
| Template splits drift from group membership | Flag in the due list; the insert is rejected by the existing expense policy |
| The dashboard query fan-out (templates for every group) | One `group_id in (…)` query over the viewer's groups; templates are few |

## 9. Acceptance criteria

1. Creating an expense with "Repeat monthly" writes one expense (with `templateId`, `period`) and
   one template in a single batch.
2. On the 1st of the next month the item appears as due for **every** group member. One member's **Add**
   removes it for all (Realtime), and a concurrent second **Add** fails cleanly with "Already added by …".
3. Variable-amount items open the pre-filled form. Fixed items write directly with a working 10-s Undo.
4. Skip removes the item for that period only. Pause hides all future periods. End date and count stop
   occurrences.
5. Due items from more than 3 periods back are not listed.
6. `.ics` export imports into a calendar with the right RRULE (fixtures checked with an ICS parser
   in tests).
7. The RLS suite: a non-member cannot read or insert templates; a member cannot create a template paying or splitting with a
   non-member; `created_by`/`group_id` are immutable; the unique index rejects a duplicate period.
8. Offline, the list renders and every write is blocked and described.
9. axe, overflow and the invariants pass in light and dark; `npm run check` is green with no budget raised.

## 10. Implementation plan (issues)

### F3a. Migration + ADR: `expense_templates`, the period unique index (`risk:high`, `tdd-tier:strict`)
- [ ] ADR `0025-expense-templates-and-recurrence.md` (records the §4.4 decision and amends ADR 0010 if accepted);
      Stakeholder Analysis (payer, other members, a member who left)
- [ ] Migration (next timestamped file): table, policies, guard, Realtime, `batch_write` arm, the
      `expenses_template_period_uniq` index; SchemaMap + contract tests
- [ ] RLS cases (§9 item 7)
- [ ] Acceptance: `test:rls` green

### F3b. Domain: `recurrence.ts` (`tdd-tier:strict`)
- [ ] `occurrences`, `periodKey`, `dueItems`, `describeRecurrence(locale)`, `toICS(template)`
- [ ] Tests: month-end, leap year, weekly across year boundary (ISO weeks), until/count, pause,
      skipped, lookback, timezone-independent date strings
- [ ] Acceptance: pure code; `npm run check` green

### F3c. Repos, hooks and the template editor
- [ ] `repos/templates.ts` (`create`, `update`, `remove`, `skip`, `createExpenseFromTemplate`,
      `createExpensesFromTemplates` batch); each starts with `assertOnline()`; `useGroupTemplates`
- [ ] `TemplateEditor` (shares `ExpenseSplitter`); "Repeat this expense…" in `ExpenseForm` create mode
- [ ] `/showcase`: `TemplateEditor`, `RecurrenceSentence`
- [ ] Acceptance: §9 items 1, 4

### F3d. Due-to-add card (dashboard + group) and calendar export
- [ ] `DueToAddCard`, Add/Undo, Add selected confirmation, Skip; `23505` → "Already added by …"
- [ ] `.ics` download; help page section
- [ ] `test:live`: create template → due (fixture clock) → add → gone
- [ ] Acceptance: §9 items 2, 3, 5, 6, 8, 9

**Order:** F3a → F3b (parallel) → F3c → F3d.

## 11. Decisions for the owner

1. **Table vs Track D inline conceptos**: adopt `expense_templates` now and let Track D's conceptos use it
   (recommended), or wait for D9/D11 as planned.
2. **Direct "Add" with Undo** for fully specified items (recommended) vs always opening the form.
3. **Who may delete a template**: any member (recommended, matches "no single controller") or creator
   + admins.
4. **Lookback window**: 3 periods.
