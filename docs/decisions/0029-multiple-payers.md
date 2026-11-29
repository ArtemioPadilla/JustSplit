# 0029 — Multiple payers: an RLS-checked `expenses.payers` column and proportional ledger pairing

## Status

`Proposed`, awaiting owner decision. `risk:high` (plan issues F8a/F8b, Track F: a schema and policy
change on a money table and a change to balance maths). Refines the ledger pairing of
[ADR 0014](./0014-settlements-ledger.md) and extends §D of [ADR 0013](./0013-membership-lifecycle.md).
Nothing here is implemented.

Open questions (spec F8 §11), none resolved:

1. **Build now or keep the two-expense workaround** (ranked 8th: parity, not new value).
2. **Who may delete** a multi-payer expense: the creator or any payer (proposed) vs the creator or
   the primary payer only.
3. **Primary payer rule**: largest amount (proposed) vs the first listed.

Date: 2026-11-29

## Context

"The hotel was 600: Ana paid 400 on her card and Beto paid 200 in cash." Today that is two expenses
(or an expense plus a fake settlement). Both give correct balances, but misrepresent what happened
and double the rows. Splitwise, Settle Up and Splid support multiple payers.

Payer identities **move money**, so they must be checked by RLS, as `paid_by` is today (`paid_by` in
`member_ids`). An overflow key cannot be checked: [ADR 0002](./0002-canonical-schema-and-rls.md)
records that no policy and no check constraint inspects `extra`. The ledger (ADR 0014) pairs each
split with one payer, `paidBy`; 29 non-test modules read `paidBy` today. Spec D9's Track D list of
things not built includes multiple payers; F8 is a separate Track F decision.

## Decision

### 1. A column, not an overflow key (one migration under `db/migrations/`)

```sql
alter table public.expenses
  add column payers jsonb not null default '[]'::jsonb
  check (jsonb_typeof(payers) = 'array');
```

- `payers = []` means a single payer, `paid_by`: every existing row, **no backfill**.
- When non-empty: `[{ userId, amount }]`, at least 2 entries, distinct `userId`s, each amount > 0,
  summing to `amount`, enforced by a `check` through an immutable SQL function
  `payers_ok(payers, amount)`, written like ADR 0018's `expense_splits_valid()` (numbers, at most 200
  entries, sum within 0.01); the form keeps each amount in the currency's unit (ADR 0020).
- `paid_by` must equal the payer with the largest amount (ties broken by the lowest `userId`), so
  every existing reader of `paid_by` (the delete policy, CSV `paid_by`, display) keeps a meaningful
  value (question 3).
- SchemaMap `columnMap`: `payers` → `payers`, a JustSplit-only top-level field mapped to a real
  column. The universal `Expense.paidBy` in `@cyber-eco/types` is unchanged.

### 2. Policy changes

| Policy                                             | Today                                                                                         | Proposed                                                                                                |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `expenses_insert` / `expenses_update` `with check` | `paid_by = any(member_ids)` ∧ every `splits[].userId` in `member_ids` ∧ the membership mirror | **plus** every `payers[].userId` in `member_ids` (`jsonb_array_elements`, the same pattern as `splits`) |
| `expenses_delete`                                  | `created_by = uid` ∨ `paid_by = uid`                                                          | **plus** `uid` in `payers[].userId` (question 2)                                                        |
| ADR 0013 §D "edits check only what changed"        | applies to `splits` and `member_ids`                                                          | extended to `payers`: newly added payers must satisfy the mirror                                        |

The RLS suite gains, per command: a payer outside `member_ids` is rejected; payers not summing to
`amount` are rejected by the check; `paid_by` not being the largest payer is rejected; any payer can
delete; a non-member payer id written through `batch_write` is rejected; and a contract test updates
`payers` through the `batch_write` `update` path.

### 3. Ledger pairing (the ADR 0014 refinement)

ADR 0014 §1: each split whose user is not the payer credits the payer and debits that user by the
same converted amount. **With payers**, each split's amount `s` is credited to the payers in
proportion to what each paid: payer `j` with `p_j` of total `A` is credited `s × p_j / A`, and the
split's user is debited the same, skipping `j` = the split's user. Computed in the currency's smallest
unit with largest-remainder rounding per split, so each split's credits sum exactly to `s` and the
balances of a scope still sum to 0 by construction (ADR 0014's invariant); converted balances still go
through ADR 0021's zero-sum rounding, and a pair's debt in one currency still settles in it. With a single payer this reduces
exactly to today's formula; a byte-for-byte fixture test pins it. Everything else in ADR 0014
(settlements, scopes, suggestions, the trust statement, rounding tolerance) is unchanged.

### 4. One helper for every money reader

`src/domain/payers.ts#payerShares(expense)` returns `[{ userId, amount }]` (one element when `payers`
is empty). `ledger`, `dashboard.balancesWithUser`, `events` stats, `expenseCalculator`,
`useSuggestions` and `csvExport` read payers only through it. A lint-style test greps `src/domain`
and `src/components` for raw `.paidBy` reads in money paths and fails outside an allowlist of
display-only uses. CSV keeps `paid_by` as the primary payer and adds a `payers` column
(`Ana:400.00;Beto:200.00`). The expense write stays blocked offline
([ADR 0015](./0015-writes-require-a-connection.md)).

## Alternatives considered

1. **Keep the two-expense workaround.** Correct balances today, no schema change; poorer fidelity and
   twice the rows. Open question 1.
2. **Payers as an overflow key in `extra`.** Rejected: no policy may inspect `extra` (ADR 0002), so
   payer ids would escape the `member_ids` check and could name non-members.
3. **An expense plus a "fake" settlement** (the other workaround in use today). Rejected (spec
   §1): it gives correct balances but records a payment between people that never happened, where
   ADR 0014 treats a settlement as an attestation of a real payment.
4. **First-listed payer as primary.** Open question 3; the largest amount keeps `paid_by` meaningful
   for readers that see only it.

## Consequences

**Positive** — one expense matches what happened; payer ids are checked by RLS like `paid_by`;
balances equal the two-expense workaround (the spec's 600 hotel: Ana +250, Beto +50, Carla −150,
Dani −150); single-payer rows are untouched.

**Negative** — the widest code change of Track F (29 modules read `paidBy`); a missed reader computes
a wrong balance (mitigated by the helper, the grep test and fixtures over every balance surface); a
new check function and three policy edits on a money table; any payer gains delete rights
(question 2).

**Neutral** — `@cyber-eco/types` is unchanged (JustSplit-only field via `columnMap`; an upstream PR
is optional); F7 drafts, if accepted, carry `payers` in their payload.

## Stakeholder Analysis

| Stakeholder                           | Impact                                                                         | Mitigation                                                                                                            |
| ------------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| Each payer                            | Credited in proportion to what they paid; may delete the expense (question 2). | The sum must equal the amount (DB check); the breakdown is always visible on detail.                                  |
| Participants (debtors)                | Their debt is split across payers instead of owed to one person.               | Same total owed; pairwise balances follow the proportional rule; fixtures prove equality with the workaround.         |
| The primary payer (`paid_by`)         | Shown as payer wherever only `paid_by` is read.                                | The largest-payer rule is enforced by the DB; "Ana + Beto paid" on lists.                                             |
| A member who claims someone else paid | Could inflate another member's credit to offset a debt.                        | Equally possible today with `paid_by`; payers restricted to `member_ids` by RLS; visible in F6's history if accepted. |
| Existing data and single-payer users  | None: `payers = []`, no backfill.                                              | Byte-identical single-payer fixtures.                                                                                 |
| Future contributors                   | Must not read `paidBy` directly for money.                                     | `payerShares`, the grep test and its allowlist.                                                                       |

## Supersedes

None. **Amends** [ADR 0014](./0014-settlements-ledger.md) §1 (per-split pairing with one payer
becomes proportional pairing over `payerShares`; the zero-sum invariant and everything else stand)
and **extends** [ADR 0013](./0013-membership-lifecycle.md) §D to `payers`. Adds `payers` to the
columns spec D10's policies read (`paid_by` stays). Deviates from spec D9's Track D "explicitly not
built" list, which named multiple payers, as a separate Track F decision.

## References

- Spec F8: [`../superpowers/specs/2026-11-29-f8-multiple-payers-design.md`](../superpowers/specs/2026-11-29-f8-multiple-payers-design.md)
  (§4 data model and RLS, §4.3 ledger, §11). The spec and the roadmap land on `inceptor` with PR #58;
  until it merges, these links resolve only on branch `docs/feature-specs-2026-12`.
- Roadmap: `docs/planning/2026-12-feature-roadmap.md` §4, §6 item 7
- Spec D9, D10: `docs/superpowers/specs/2026-09-18-inceptor-migration-design.md`
- [ADR 0002](./0002-canonical-schema-and-rls.md), [ADR 0013](./0013-membership-lifecycle.md),
  [ADR 0014](./0014-settlements-ledger.md), [ADR 0015](./0015-writes-require-a-connection.md)
- Issue #65
