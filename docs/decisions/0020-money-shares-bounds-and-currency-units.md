# 0020 — Money shares, bounds and currency units

## Status

`Accepted` — `risk:high`. Plan B21c. No migration: the database already bounds amounts at `numeric(14,2)`;
this decision moves the same bounds in front of it so a person gets a reason instead of a generic failure.
Does not change [ADR 0014](./0014-settlements-ledger.md) (the ledger) or [ADR 0015](./0015-writes-require-a-connection.md).

Date: 2026-11-29

## Context

An audit of the expense and settlement amounts found that money could be wrong without any error:

1. The split editor stored what was typed. A percentage split of 150 / -50 passed (`min={0}` is advisory) and
   saved a **negative share**, which makes the non-payer a creditor: it inverts who owes whom. Exact shares were
   stored with three decimals, unlike every other money path, which uses whole cents.
2. Amounts had no ceiling. A value above `numeric(14,2)` failed with "Could not save, try again", which can
   never succeed; very large values lost precision as floats before reaching the database.
3. JPY and KRW (no minor unit) were split into fractions of a yen.
4. The money text was ambiguous: `$` for USD, MXN, CAD, BRL; no thousands separator; `$-5.00`; the split editor
   hard-coded `$`; "0.0% left to assign" was printed for a real 0.01 gap.
5. The CSV export had no per-person shares, no payments and a browser-locale date.

## Decision

1. **A share is never negative, non-finite or smaller than the currency's smallest unit.** `validateSplit`
   refuses it in the editor; `CreateExpenseInputSchema` refuses a negative or non-finite split at the repo
   boundary. The rule lives on the _write_ schema only: stored rows are never re-judged, so a legacy row can
   still be read and corrected.
2. **One ceiling, `MAX_AMOUNT` = 999,999,999,999.99 (`numeric(14,2)`).** Both forms, `SettleInputSchema` and
   `CreateExpenseInputSchema` use it, with "too large" copy.
3. **The unit follows the currency.** `decimalsFor()` (0 for JPY/KRW, 2 otherwise) drives the form validation,
   `materializeSplits`, `formatCurrency` and the CSV. The `numeric(14,2)` column stays as it is: a whole yen is a
   valid `numeric(14,2)`. Ledger rounding (`round2`) is left at two decimals on purpose: it never _creates_ a
   fraction of a yen, because every stored JPY amount is already whole. A three-decimal currency (KWD, BHD) is
   not supported and would need a schema change; none is in `SUPPORTED_CURRENCIES`.
4. **`formatCurrency` is `Intl.NumberFormat`** (en-US): grouping, the currency's decimals, `MX$`/`CA$`/`R$`
   instead of a bare `$`, sign before the symbol, no `-$0.00`.
5. **The CSV carries what a spreadsheet needs**: ISO `YYYY-MM-DD` dates, a `Splits` column
   (`Ana:50.00;Beto:50.00`), and a separate payments export (`settlementsToCSV`).

## Stakeholder Analysis

| Stakeholder                                        | Effect                                                                                                                           | Mitigation                                                                                                                                    |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Person splitting with exact amounts or percentages | A previously accepted entry (negative, third of a cent) is now refused. Honest: those saved wrong debts.                         | The status line says why ("Shares cannot be negative.", "Shares must be whole cents."), is announced politely, and never blocks equal splits. |
| Member who is owed money                           | A negative share can no longer turn a debtor into a creditor, or the reverse.                                                    | Enforced in the editor and again at the repo schema; RLS is untouched.                                                                        |
| Person using JPY or KRW                            | Whole units only, no fractional shares; amounts display without `.00`.                                                           | The error names the currency ("JPY has no decimals. Enter a whole amount.").                                                                  |
| Person with existing data                          | Old rows still load: the new bounds are on the write schema only. Edits of an old row with a negative share must fix it to save. | By design: saving a wrong debt again is the harm being removed.                                                                               |
| Spanish-speaking, spreadsheet user                 | ISO dates parse in every locale; per-person shares reproduce balances.                                                           | Column order changed (a `Splits` column was inserted after Participants): anyone with a saved import template must update it.                 |
| Person reading balances                            | `MX$100.00` instead of `$100.00` for pesos; thousands separators.                                                                | Intended; it removes a real ambiguity.                                                                                                        |
| Owner / maintainer                                 | No migration, no new dependency, no budget change.                                                                               | Tests lock the bounds and formats.                                                                                                            |

## Consequences

- A bounds change is one constant. Adding a currency means one line in `decimalsFor` if it has no minor unit.
- Not done here (follow-ups): converted amounts in the CSV, ledger rounding by currency, a `CHECK (amount >= 0)`
  on split rows (splits live inside a jsonb column; a constraint there needs its own migration and RLS test and
  belongs with B21a's database integrity work).
