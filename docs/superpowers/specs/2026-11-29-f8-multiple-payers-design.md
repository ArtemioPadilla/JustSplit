# F8 — Multiple payers per expense — Design spec

**Status:** proposed (2026-11-29) · **Owner:** @ArtemioPadilla · **Roadmap:** `docs/planning/2026-12-feature-roadmap.md` (rank **8 of 9**) · **Track:** F (issue ids `F8a`…) · **Requires:** proposed ADR 0029 (schema + policy change on `expenses`; refines ADR 0014's ledger pairing)

> Design only; no application code changed. Of all nine features this touches the most code: 29
> non-test modules read `paidBy` today.

## 1. Problem and evidence

"The hotel was 600: Ana paid 400 on her card and Beto paid 200 in cash." Today this has to be entered as two
expenses (400 and 200, each split four ways) or as an expense plus a fake settlement. Both work
arithmetically, but they misrepresent what happened, double the rows, and confuse the trip timeline.

- **Original product docs.** User story 4 ("customize the splitting method") and functional requirements
  §Payment Tracking ("track partial payments and reimbursements") come close, but nothing names multiple payers.
- **Competitors** (roadmap §2). Splitwise, Settle Up and Splid support multiple payers (Splid's example: "one person paid the
  bill but another chipped in $10"). Tricount: not explicit. **This is a parity feature**, and its absence is
  noticed by groups switching from those apps.
- **Workaround quality.** Two expenses give the correct balances today, so the gap is UX and data fidelity,
  not money. That, plus the size of the change, is why it ranks 8th.

## 2. User stories

1. As a **trip member**, I want to record one expense paid by two or more people with their amounts, so the
   timeline shows one hotel, not two.
2. As a **household**, I want the weekly shop paid partly by each flatmate to be one entry.
3. As a **participant**, I want balances to reflect each payer's contribution exactly.
4. As a **viewer**, I want lists to show "Ana + Beto paid" without clutter.

## 3. UX flow

- In the expense form, "Paid by" stays a single picker by default. A link **Multiple people paid** turns it
  into a list: person + amount rows, "+ Add payer", and a live remainder ("200.00 left to assign"). The
  amounts must sum to the expense amount (Save is blocked otherwise, with an inline explanation and
  **[Assign remainder to Ana]**).
- Lists and cards: "Ana + Beto paid 600.00 EUR" (or "Ana + 2 others"). The detail view shows the payer
  breakdown.
- CSV export: `paid_by` stays the primary payer, and a new `payers` column reads `Ana:400.00;Beto:200.00`
  (additive; existing columns untouched).

## 4. Data model and RLS (`risk:high`)

### 4.1 Column, not overflow

Payer identities **move money**, so they must be checked by RLS. The existing rule is "`paid_by` ∈
`member_ids`". An overflow key cannot be (ADR 0002: no policy inspects `extra`). Therefore:

```sql
alter table public.expenses
  add column payers jsonb not null default '[]'::jsonb
  check (jsonb_typeof(payers) = 'array');
```

- `payers = []` means a single payer, `paid_by` (every existing row; no backfill).
- When non-empty: `[{ userId, amount }]`, ≥ 2 entries, distinct userIds, each amount > 0, sum = `amount`
  (a `check` via an immutable SQL function `payers_ok(payers, amount)`, written like B21a's
  `expense_splits_valid()`: numbers, at most 200 entries, sum within 0.01; the form keeps each amount in the
  currency's unit, `decimalsFor`, ADR 0020). `paid_by` must equal the payer
  with the largest amount (ties broken by the lowest userId), so every existing reader of `paid_by` (the
  delete policy, legacy views, CSV `paid_by`) keeps a meaningful value.
- SchemaMap `columnMap`: `payers` → `payers`. It is a JustSplit-only top-level field mapped to a real column,
  which the SchemaMap supports. The universal `Expense.paidBy` is unchanged upstream.

### 4.2 Policy changes

| Policy | Today | Proposed |
|---|---|---|
| `expenses_insert` / `expenses_update` `with check` | `paid_by = any(member_ids)` ∧ every `splits[].userId` ∈ `member_ids` ∧ mirror | **plus** every `payers[].userId` ∈ `member_ids` (`jsonb_array_elements`, the same pattern as `splits`) |
| `expenses_delete` | `created_by = uid` ∨ `paid_by = uid` | **plus** `uid` ∈ `payers[].userId` (any payer may delete; owner decision §11.2) |
| ADR 0013 §D "edits check only what changed" | applies to `splits` and `member_ids` | extended to `payers` (newly added payers must satisfy the mirror) |

The B2b suite gains, per command: a payer outside `member_ids` is rejected; payers not summing to `amount` are rejected by
the check; `paid_by` not being the largest payer is rejected; any payer can delete; a non-member payer
id inserted via `batch_write` is rejected.

### 4.3 Ledger (ADR 0014 refinement)

Today each split credits `paidBy` and debits its user. With payers, each split's amount is credited to the
payers **in proportion to what each paid**: for a split of `s` and payer `j` with `p_j` of total `A`, credit
`s × p_j / A` to `j` and debit the same from the split's user, skipping `j = user`. Computed in the currency's
smallest unit with largest-remainder rounding per split, so every split's credits sum exactly to `s` and
balances still sum to 0 by construction (ADR 0014's invariant); converted balances then go through
`roundBalancesZeroSum` as today (ADR 0021), and a pair's debt in one currency still settles in it. With a single payer this reduces exactly to today's formula, and a
byte-for-byte fixture test pins it.

Every module that reads `paidBy` for money (`ledger`, `dashboard.balancesWithUser`, `events` stats,
`expenseCalculator`, `useSuggestions`, `csvExport`) goes through one new helper,
`domain/payers.ts#payerShares(expense)`, which returns `[{ userId, amount }]` (a single element when
`payers` is empty). A lint-style test greps `src/domain` and `src/components` for raw `.paidBy` reads in money
paths and fails outside an allowlist (display-only uses).

## 5. Offline behaviour

No change in principle: the expense write is blocked offline (ADR 0015). F7 drafts carry `payers` in their
payload.

## 6. Accessibility

- The payers list is a `fieldset` with legend "Who paid". Each row has a labelled person select and amount
  input. The remainder is in a polite live region, debounced.
- The "Multiple people paid" toggle is a button with `aria-expanded`. Collapsing back to one payer asks
  for confirmation when amounts were entered.
- List text "Ana + 2 others paid" has an accessible name listing everyone.

## 7. Ethics review

| # | Item | Answer |
|---|---|---|
| 1 | Intent | Record reality faithfully; fewer workaround rows. |
| 2 | No deception | The sum must match; the breakdown is always visible on detail. |
| 3–5 | | None. |
| 6 | Surveillance | None new. |
| 7 | Vulnerable groups | Clearer records reduce disputes. No new exposure: payers are already members. |
| 8 | Unintended outcomes | *Claiming someone else paid* (inflating their credit to offset your debt, or vice versa): equally possible today with `paid_by`, and visible in F6's history. RLS restricts payers to members. |

Tier 2 (`risk:high`: policy change on a money table).

## 8. Risks

| Risk | Mitigation |
|---|---|
| A missed `paidBy` reader computes a wrong balance | `payerShares` helper + the grep test + plan issue D2-style fixture suite over every balance surface |
| Upstream `@cyber-eco/types` drift | JustSplit-only field via `columnMap`; an upstream PR is optional (after C1) |
| Rounding | Largest remainder per split, tests at 1/3 splits and odd cents |
| `batch_write` `update` path | Its column-type lookup covers `jsonb`; a contract test updates `payers` |

## 9. Acceptance criteria

1. A 600 hotel paid 400/200, split equally among four, gives balances Ana +250, Beto +50, Carla −150 and Dani −150,
   equal to the two-expense workaround.
2. Single-payer expenses produce byte-identical balances to today on the existing fixtures.
3. The RLS suite cases in §4.2 pass. The `paid_by` = largest payer rule is enforced by the DB.
4. Lists, detail, timeline, dashboard, settlements and CSV render payers. The grep test passes.
5. axe, overflow and invariants pass. `npm run check` and `test:rls` are green.

## 10. Implementation plan (issues)

### F8a. ADR 0029 + migration: `expenses.payers`, `payers_ok`, policy updates (`risk:high`, `tdd-tier:strict`)
- [ ] Column, check function, insert/update/delete policies, ADR 0013 §D extension; SchemaMap
      `columnMap`; contract test for `batch_write` update; RLS suite cases; Stakeholder Analysis

### F8b. Domain: `payerShares` + ledger and every balance consumer (`risk:high`, `tdd-tier:strict`)
- [ ] `domain/payers.ts`; refactor `ledger`, `dashboard`, `events`, `expenseCalculator`, `useSuggestions`,
      `csvExport` onto it; byte-identical single-payer fixtures; the grep test
- [ ] Acceptance: §9 items 1, 2

### F8c. Expense form + display surfaces
- [ ] Payers editor in `ExpenseForm`; list, detail, timeline and dashboard rendering; CSV `payers` column
- [ ] `/showcase`: `PayersEditor`; `test:live` walk
- [ ] Acceptance: §9 items 4, 5

## 11. Decisions for the owner

1. **Build now or keep the two-expense workaround** (it ranks 8th: parity, not new value).
2. **Who may delete** a multi-payer expense: creator or any payer (proposed) vs creator or primary payer only.
3. **Primary payer rule**: largest amount (proposed) vs the first listed.
