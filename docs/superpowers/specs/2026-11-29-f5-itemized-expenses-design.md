# F5 — Itemized expenses (split a receipt line by line) — Design spec

**Status:** proposed (2026-11-29) · **Owner:** @ArtemioPadilla · **Roadmap:** `docs/planning/2026-12-feature-roadmap.md` (rank **5 of 9**) · **Track:** F (issue ids `F5a`…)

> Design only; no application code changed. **No schema or RLS change**: items are an input method
> that produces the existing `exact` split.

## 1. Problem and evidence

At a restaurant or supermarket run, "split equally" is unfair (one person had wine, another skipped
dessert), and "exact" makes someone sum each person's lines on a calculator before typing totals.
This is the classic friends-dinner and shared-groceries problem.

- **Original product docs.** The feature matrix lists "Scan receipts via OCR" (Could Have). User story 4 says
  "customize the splitting method (by percentage, **usage**, or custom weights)". Itemization is the
  usage split.
- **Competitors** (roadmap §2). Splitwise Pro's flagship is receipt scanning plus **itemization**, but
  reviews call the OCR unreliable. Tricount, Settle Up and Splid have nothing comparable. Settle Up has
  photo attachments only.
- **The assignment step is the value, not the OCR.** Typing six lines takes 40 seconds. Assigning
  them to people is what nobody can do on a calculator. OCR adds a server or a multi-megabyte WASM bundle,
  sends receipts to a third party, and is wrong often enough to need the same manual review. It is
  deferred (§11.2).

## 2. User stories

1. As a **friend at dinner**, I want to add receipt lines (name, price), tap who had each, and have
   tax and tip shared proportionally, so everyone pays for what they ordered.
2. As a **flatmate** after groceries, I want most items "shared by all" and a few assigned to one
   person.
3. As a **participant**, I want to open the expense and see which lines are mine and how my share was
   computed.
4. As the **payer**, I want the item total checked against the receipt total, so a missed line is
   caught before saving.
5. As someone **editing later**, I want to fix one line and have the split recomputed.

## 3. UX flow

In the expense form, the split method selector gains a fourth option, **By item**, beside Equal,
Percentage and Exact (the stored `split_type` stays `exact`, §4).

```
Items                                   Who had it
Margherita              12.00   [A][B][C][D] ← tap avatars (default: everyone)
Wine (bottle)           28.00   [A][B]
Tiramisu                 7.50   [C]
+ Add item
Subtotal  47.50
Tax / service / tip   [ 10 % ▾ | amount ]   shared in proportion to each person's items
Total     52.25   (receipt total: 52.25 ✓)
Per person: Ana 18.70 · Beto 18.70 · Carla 11.55 · Dani 3.30
```

- Lines: name (optional, defaults to "Item 1"), quantity × unit price or a line amount, and
  participants (multi-toggle avatars; "Everyone" chip; long-press or ⋯ for "split by quantity", for example 2 of 3
  pizzas).
- **Extras**: tax, service and tip as a percentage or amount, distributed proportionally to item
  subtotals (the default) or equally (a toggle). Discounts are negative extras.
- **Receipt total check**: the expense amount field becomes "Receipt total". If items + extras ≠ total,
  an inline, non-blocking message reads "Items add up to 50.25, 2.00 less than the receipt total. Add the
  missing item or assign the difference" with **[Split the difference equally]**. Saving is allowed
  only when they match (to the cent), so the stored `splits` always sum to `amount` (plan issue D2's
  invariant).
- The receipt photo (B10 `ReceiptUploader`) shows beside the items on 1280px, and in a collapsible
  strip above them on 375px, for reference while typing.
- **Expense detail** shows an "Items" table with assignment chips and a "How your share was computed"
  disclosure for the viewer.

## 4. Data model and RLS

**No migration.** The expense row stays:
- `split_type = 'exact'`, `splits = [{ userId, amount }]` materialised from items by
  `src/domain/itemize.ts`. **This is the only thing balances read** (ADR 0014 ledger, `netBalances`
  over `splits[]`).
- A new **overflow** key `items` (a flat top-level field on the JustSplit expense type; the SchemaMap
  routes it into `extra`; the app never names `extra`, CLAUDE.md rule 10):
  `items: { id, name, amount, quantity?, userIds: string[], shares?: Record<uid, number> }[]` plus
  `itemExtras: { kind: 'tax'|'tip'|'service'|'discount', mode: 'percent'|'amount', value, distribution:
  'proportional'|'equal' }[]`. Zod schemas cap it at 100 items, names ≤ 60 chars.
- The B3/D1 overflow allowlist test gains `items` and `itemExtras` for `expenses`.

**RLS impact: none, and argued.** Policies check `paid_by` and every `splits[].userId` ∈ `member_ids`.
They do not inspect `extra` (ADR 0002). Items are therefore **descriptive and unprotected**, exactly like
`notes`: a member could edit `items` so that it disagrees with `splits`. Consequences:
1. Balances are unaffected, because they read `splits`.
2. The detail view recomputes splits from items and, on a mismatch, shows "These items don't match the
   saved split. The saved split is what counts" with an **Edit** affordance. It never silently "fixes"
   anything.
3. `items[].userIds` naming a non-member leaks nothing: names resolve through `find_profiles_by_ids`,
   which returns only co-members, so an unknown id renders as "Someone".

The trust statement (ADR 0002/0014: overflow keys are attestations by whoever wrote them) is added to
the help copy for items.

Rounding (`itemize.ts`): per-person totals are computed in the currency's smallest unit (cents, or whole
yen and won: `decimalsFor`, ADR 0020) with largest-remainder rounding. The remainder units go to the payer's
share if the payer is a participant, otherwise to the largest share (the same rule as the equal split).
Tested to sum exactly to `amount`. An amount finer than the unit (half a yen) is refused, not rounded away.
**No negative share** (ADR 0018, ADR 0020): an equal discount larger than someone's items would push their
share below zero, which `validateSplit` and the database both refuse, so the form says "The discount would
give Dani a negative share. Spread it in proportion to the items instead." Item amounts are capped at
`MAX_AMOUNT`.

## 5. Offline behaviour

Entering items is local form state. Saving is a write: blocked offline (ADR 0015), and the form stays
mounted with every item. With F7 (offline drafts), an itemized expense can be saved as a device draft.
Items are part of the draft payload.

## 6. Accessibility

- The items list is a list of `fieldset`s, each with a legend "Item 2: Wine". The participant toggles are
  `aria-pressed` buttons labelled with full names ("Ana had Wine").
- "Everyone" is a toggle with a state. Per-person totals update in a polite live region, debounced 500 ms,
  announced as a single sentence.
- The mismatch message is tied to the total field with `aria-describedby` and is not colour-only.
- Keyboard: Enter in a price field adds a new line and focuses its name. Delete-line buttons are labelled.
- 375px: each item is a card with the avatars wrapping under the name and price. The per-person summary is
  sticky at the bottom.

## 7. Ethics review

| # | Item | Answer |
|---|---|---|
| 1 | Intent | Fairer splits when consumption differs. Reduces the quiet resentment of equal splits. |
| 2 | No deception | The saved split is shown as authoritative. Mismatches are surfaced, never auto-corrected. |
| 3 | Persistence | None. |
| 4 | Credibility | No "AI" or "smart scan" labels. Arithmetic only. |
| 5 | Emotion | None. |
| 6 | Surveillance | Item-level data reveals what each person consumed (alcohol, for example) to every group member, the same visibility as the expense. The help copy says so, and "Everyone" remains one tap for people who prefer not to itemize. |
| 7 | Vulnerable groups | Item-level visibility could expose diet, health or alcohol use. Itemizing is opt-in per expense, and names are optional ("Item 3"). |
| 8 | Unintended outcomes | *Pettiness over cents*: none designed in. "Split the difference equally" keeps small gaps easy. *A member edits items to misrepresent*: the saved split is authoritative and a mismatch is visible. |

Tier 1.

## 8. Risks

| Risk | Mitigation |
|---|---|
| Form complexity hurts the common quick-add | "By item" is opt-in; the default split method is unchanged |
| Bundle size of the expense form | Item editor lazy-loaded when "By item" is chosen; `check:budgets` green without raising a budget |
| Rounding disagreements | Strict tests; the cents rule documented in the UI disclosure |
| `items` drift vs `splits` | Detail-view mismatch notice; tests |

## 9. Acceptance criteria

1. The three-person dinner fixture (shared pizza, wine for two, one dessert, 10 % service proportional)
   stores `split_type='exact'` with splits summing to the amount to the cent, and `items`/`itemExtras` as
   overflow keys (asserted on the row against `supabase start`).
2. Save is disabled until items + extras equal the receipt total. "Split the difference equally" fixes
   it in one tap.
3. Balances on `/settlements` equal those of the same split entered manually as Exact.
4. Editing one line recomputes the splits. The detail view shows a mismatch notice when `items` and `splits`
   disagree (fixture written directly to the DB).
5. The B2b suite is unchanged and green. The overflow allowlist test includes `items` and `itemExtras`.
6. axe, overflow and invariants pass at 375px and 1280px in both themes. `npm run check` is green.

## 10. Implementation plan (issues)

### F5a. Domain: `itemize.ts` + schemas (`tdd-tier:strict`)
- [ ] `itemsToSplits(items, extras, amount, payerId)`, `reconcile(items, extras, amount)`,
      `explainShare(items, extras, uid)`; Zod `ItemSchema`/`ItemExtraSchema`; overflow allowlist update
- [ ] Tests: proportional and equal extras, discount, quantities, rounding remainder rules, multi-currency
      (items share the expense currency; no per-item currency), 100-item cap

### F5b. Expense form "By item" + detail view
- [ ] `ItemizedSplitEditor` (lazy), integration with `ExpenseSplitter`, receipt photo side-by-side;
      detail-view Items table, share explanation, mismatch notice
- [ ] `/showcase`: `ItemizedSplitEditor`; `test:live` walk adds an itemized expense
- [ ] Acceptance: §9

## 11. Decisions for the owner

1. Proceed without OCR in v1 (recommended).
2. **OCR later**: on-device (Tesseract WASM, about 2–4 MB lazy, private, slow) vs a third-party API (needs
   a server, an ADR amending spec D10 and a privacy review). Recommendation: revisit only with usage data.
3. Per-item currencies: out of scope (one receipt, one currency).
