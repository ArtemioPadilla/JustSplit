# 0030 — Itemized expenses: `items` and `itemExtras` are descriptive overflow keys

## Status

`Proposed`, awaiting owner decision. `risk:high` (plan issue F5b, Track F: it changes `src/lib/data`
through the expense schema, the overflow allowlist and the update patch type, centinela §5.1). Builds
on the F5 spec (`docs/superpowers/specs/2026-11-29-f5-itemized-expenses-design.md` §4) and the pure
domain of F5a (`src/domain/itemize.ts`, `src/schemas/items.ts`). Relies on
[ADR 0002](./0002-canonical-schema-and-rls.md) (the overflow column is not inspected by any policy) and
[ADR 0014](./0014-settlements-ledger.md) (balances read `splits`). Adds nothing to the database.

(Numbered 0030 because 0025 to 0029 were taken by the time F5b landed; the F5 spec does not pin a number.)

## Context

At a restaurant or a supermarket run, "split equally" is unfair and "exact" makes someone add up each
person's lines on a calculator. F5 adds a **By item** method to the expense form: receipt lines, who had
each, and tax/tip/service/discount extras. The stored expense stays an `exact` split.

Two facts shape the data model:

1. **Balances must keep reading `splits` only.** The ledger (ADR 0014) pairs each split with the payer.
   If it also read items, a forged or stale item list could move money.
2. **No policy inspects the overflow column** (`extra`, ADR 0002; the app never spells that name, CLAUDE.md
   rule 10). Policies check `paid_by` and that every `splits[].userId` is in `member_ids`. Anything we put
   in `extra` is therefore writable by every member of the expense and unprotected, exactly like `notes`.

The question is where the items live and what we are allowed to believe about them.

## Decision

### 1. Two new overflow keys on the expense type

`items` and `itemExtras` are flat, top-level, JustSplit-only fields of the expense (Zod:
`src/schemas/expense.ts`, validated by `ItemsSchema` / `ItemExtrasSchema` of `src/schemas/items.ts`:
at most 100 items, names of at most 60 characters, a positive cent-exact price, `userIds` without
repeats). They are listed in `OVERFLOW_KEYS.expenses` (`src/schemas/overflow.ts`), the single declared
allowlist that `overflow.test.ts` proves equals "write-input keys with no column in `db/migrations/`".

- **No migration and no policy change.** The relational adapter already folds every field that has no
  mapped column into the overflow column on write and spreads it back flat on read
  (`relational-adapter.ts`, `splitFields` / `fromRow`). `updateDocument` merges overflow keys on the
  server (`extra = extra || patch`), so writing `items` never erases `conceptId`, `settledAt` or any
  other key: the B5a contract test for that is unchanged and green.
- **A write is strict, a read is tolerant.** `CreateExpenseInputSchema` rejects a malformed `items`
  (the repo's `create` and `createWithReceipts` parse it), so the honest client cannot store one. The
  read schema treats a malformed or `null` value as absent (`.catch(undefined)`), so one bad row can
  neither break a list nor throw in a detail view. Because no policy checks the column, "strict on write"
  is an early, honest no, not a guarantee; the guarantee is Decision §3.
- **`null` clears a key.** The overflow merge can only overwrite, never delete. Leaving By item on an
  existing expense patches `items` and `itemExtras` to `null` (`ExpensePatch` in `src/schemas/expense.ts`
  allows exactly that), and a read maps `null` to absent. Without it a stale receipt would outlive the
  split it no longer describes.

### 2. The split stays `exact`, materialised, and is the only authority

`split_type = 'exact'` and `splits = [{ userId, amount }]` are produced from the items by
`itemsToSplits` (F5a) in the currency's smallest unit with largest-remainder rounding, and the form
refuses to save unless items plus extras equal the receipt total to the cent (Save is `aria-disabled`
with the reason, never a bare `disabled`). `memberIds`, `paidBy` and the membership rules are the
existing ones, untouched. **Balances read `splits` and nothing else** (`netBalances`, ADR 0014);
`items` never reaches the ledger, the dashboard or an export of money.

### 3. Items are attestations and descriptive only

A member can edit `items` after the fact so that it disagrees with `splits`. That changes **no money**
(Decision §2) and is made visible, not silent:

- The detail view recomputes the splits from the items (`itemsToSplits`) and compares them with the saved
  `splits` to the smallest unit. If they differ, or the items no longer add up to `amount`, it shows
  _"These items don't match the saved split. The saved split is what counts"_ with an **Edit** link,
  hides the "How your share was computed" disclosure (numbers from untrusted items are not presented as
  the viewer's share), and **never auto-fixes** anything.
- **A malformed `items` cannot change money**: the read drops it (Decision §1), `splits` and `amount` are
  separate fields parsed on their own, and the ledger does not look at `items`.
- Help copy on the detail view says what the trust statement is: items are noted by whoever saved the
  expense and are visible to everyone who can see it; the saved split is what counts.

### 4. An unknown uid in `items` renders as "Someone"

`items[].userIds` may name a person who is not a member of the expense (the column is unchecked, so a
member could write any string). Names resolve through `find_profiles_by_ids`, which returns only people
who share a group, event or friendship with the caller. A uid it does not return renders as **"Someone"**
in the Items table, the editor and the announcement. Nothing leaks: the id is already in the row, the
lookup tells nobody anything new, and a non-member cannot gain access to the expense by being named in it
(access is `member_ids`, group and event membership, none of which read `items`).

### 5. Offline

Entering items is local form state. Saving is a write and follows [ADR 0015](./0015-writes-require-a-connection.md)
unchanged: `useCanWrite()` blocks and explains the Save button, `refuseIfOffline()` refuses the submit, and
the repo's `create` / `update` / `createWithReceipts` start with `assertOnline()`. The form stays mounted
with every typed line. `src/tests/offline-write-coverage.test.ts` is unchanged and green.

### 6. The editor is lazy

`ItemizedSplitEditor` and `domain/itemize.ts` load when "By item" is first chosen, behind
`React.lazy` in `ExpenseForm`, so `/expenses/new` keeps its page-size budget (`check:budgets`; no budget is
raised). `src/tests/lazy-boundaries.test.ts` pins that the form never imports either statically.

### Alternatives rejected

- **A real column or a child table for items.** It would need a migration, RLS policies and tests for what is
  descriptive data, and it would tempt the ledger to read it. The overflow key costs nothing and keeps the
  authority single.
- **A new `split_type = 'items'`.** Every reader of `splitType` (balances, exports, other CyberEco apps) would
  have to learn it, and a stale reader would treat the row as an unknown method. `exact` is already true.
- **Having the ledger read `items`.** Then an unprotected field would move money. Never.
- **Auto-correcting `splits` when they disagree with `items`.** It would silently rewrite what the payer and
  the other participants agreed to; the saved split is shown as authoritative instead.
- **Hiding a stale `items` instead of flagging it.** A mismatch is a fact someone should see and can fix with
  one click.
- **Reading a malformed `items` strictly.** One hand-edited row would break `/expenses/list` for everyone in
  the group.

## Consequences

**Positive** — fairer splits for dinners and shopping with no schema or policy change; the ledger and every
other reader of `splits` are unaffected; a bad or forged `items` is contained to a visible notice; the whole
feature stays behind a lazy boundary, so the common quick-add is as light as before.

**Negative** — items are unprotected, so any member of an expense can rewrite or erase them; the only
defence is detection (the mismatch notice), not prevention. The overflow column is untyped in the database,
so a future non-JustSplit writer can put anything there (the tolerant read absorbs it). Item-level data
reveals what each person had (alcohol, diet) to everyone who can see the expense; itemizing is opt-in per
expense and "Everyone" stays one tap.

**Neutral** — `OVERFLOW_KEYS.expenses` is no longer empty. `ExpensePatch` is a new, slightly wider update
type (`items` and `itemExtras` may be `null`). The edit form's patch includes the two keys only when By item
is on, or as `null` when leaving it on a row that had them.

## Stakeholder Analysis

| Stakeholder                                                            | Impact                                                                                                                                                   | Mitigation                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The payer (who saves the expense)                                      | Gets a fairer split without a calculator, and a check that the items match the receipt before saving. Can be second-guessed by anyone reading the items. | Save is blocked until items plus extras equal the receipt total to the cent; "Split the difference equally" closes a small gap in one tap; the saved split is shown as authoritative; remainder units go to the payer's share when they take part, by the same documented rule as equal splits.                                             |
| A participant whose consumption is itemized (privacy of what they had) | Everyone who can see the expense sees which lines they had (alcohol, diet, health), the same visibility as the expense itself.                           | Itemizing is opt-in per expense; names are optional ("Item 3"); "Everyone" is one tap for people who prefer not to itemize; the help copy and this ADR say who can see it; no item data leaves the expense (it is in no export of balances, no notification, no analytics).                                                                 |
| Other members of the expense or group                                  | Can read items; can edit or erase them (no policy covers the column); a stale or forged list could mislead them about who had what.                      | Balances read `splits` only, so no money moves; the detail view recomputes and shows the mismatch notice with an Edit link; nothing is auto-fixed; an unknown uid shows as "Someone".                                                                                                                                                       |
| A member editing items to misrepresent (honestly mistaken or not)      | Can make the items say something different from the split: to make another person look like they ordered more, or to hide a line.                        | The saved split is what counts and is what RLS protects (every `splits[].userId` must be a member); the disagreement is visible to everyone, not silent; the notice hides the "your share" explanation so untrusted numbers are not presented as theirs; the row's `updatedAt` and the activity feed (F6) are where who-changed-what lives. |
| Someone named in `items` who is not a member                           | An id of a non-member in `items[].userIds`.                                                                                                              | Names resolve through `find_profiles_by_ids`, which returns only co-members, so it renders "Someone"; naming a person grants them no access (membership never reads `items`).                                                                                                                                                               |
| Offline users                                                          | Cannot save an itemized expense until they reconnect.                                                                                                    | ADR 0015, unchanged: the same sentence, `aria-disabled`, nothing queued, every typed line kept.                                                                                                                                                                                                                                             |
| Screen-reader and keyboard users                                       | A dense editor with many toggles and a running total.                                                                                                    | Fieldsets with legends, `aria-pressed` buttons named "Ana had Wine", Enter in a price adds a line, the mismatch tied to the total with `aria-describedby`, one polite announcement of the per-person totals after 500 ms of quiet. A real screen reader pass stays B18's manual step.                                                       |

## Open questions

- Whether a member who is not the payer or creator should be able to edit `items` at all. Today
  `expenses_update` is member-wide, so they can edit anything on the row; narrowing that is a policy change
  and out of scope here.
- Whether the F6 activity feed should record "items edited" separately from "amount edited". Not decided.

## Supersedes

None.

## References

- Plan issue F5b (`#79`); spec `docs/superpowers/specs/2026-11-29-f5-itemized-expenses-design.md` §3, §4, §6, §10
- [ADR 0002](./0002-canonical-schema-and-rls.md), [ADR 0014](./0014-settlements-ledger.md),
  [ADR 0015](./0015-writes-require-a-connection.md)
- `src/domain/itemize.ts`, `src/schemas/items.ts`, `src/schemas/expense.ts`, `src/schemas/overflow.ts`,
  `src/components/features/expenses/ItemizedSplitEditor.tsx`, `ExpenseItems.tsx`
