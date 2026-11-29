# 0026 — Payment details on an own-row table, read by co-members through `find_payment_methods`

## Status

`Proposed`, awaiting owner decision. `risk:high` (plan issue F4a, Track F: a new table and a definer
function over sensitive data). Adds `find_payment_methods` to spec D10's enumerated server-side code.
Nothing here is implemented.

Open questions (spec F4 §11), none resolved:

1. **Ship at all, and which providers** for v1 (proposed: PayPal, Revolut, Wise, IBAN, CLABE, Other;
   Venmo, Monzo, Pix, UPI as add-ons).
2. **Default visibility** for new methods: _Only me_ (recommended) or _People I share expenses with_.
3. **SchemaMap or dedicated repo** for `payment_methods`.
4. **Legal review** of displaying bank details in the EU and Mexico.

Date: 2026-11-29

## Context

The last step of every settle-up is asking "how do I pay you?" and copying an IBAN, CLABE or handle
by hand. JustSplit never moves money and must not start: processing payments brings KYC, licences
and fees, out of character for a static app. What it can do is show the creditor's own published
details, with Copy buttons and well-formed pay links, and then offer the existing B14 "record
payment" step.

`profiles` is the hub's file copied verbatim, own-row, and **must never be widened** (spec D10), so
the details cannot go in `profiles.preferences` and be read by others.

## Decision

### 1. `payment_methods` table, own-row (one migration under `db/migrations/`)

Columns: `id`, `user_id uuid` (references `auth.users`, **on delete cascade**), `kind` (`paypal`,
`revolut`, `wise`, `venmo`, `monzo`, `iban`, `clabe`, `pix`, `upi`, `other`), `value` (1–120
characters), `holder` (≤ 80), `visibility` (`private` | `contacts`, default `private`), `position`,
timestamps. RLS enabled; select, insert, update and delete are all `user_id = (select auth.uid())`,
`with check` the same. Format validation also runs in Postgres through an immutable
`payment_value_ok(kind, value)` check (mod-97 for IBAN, the CLABE check digit), so a crafted client
cannot store a malformed IBAN. No Realtime (own-row).

Reached through a small dedicated repo inside `src/lib/data/` (like `profiles`), not the SchemaMap,
unless question 3 decides otherwise; the repo is the only caller either way (CLAUDE.md rule 7). Every
writer in `repos/paymentMethods.ts` starts with `assertOnline()` ([ADR 0015](./0015-writes-require-a-connection.md)).

### 2. `find_payment_methods(p_user_id text)`

`security definer`, `set search_path = public, pg_temp`; execute revoked from `public, anon`,
granted to `authenticated`. Returns `kind, value, holder, position` of `p_user_id`'s methods with
`visibility = 'contacts'`, **only when** the caller and `p_user_id` share at least one row by the same
relationship test `find_profiles_by_ids` uses (a friendship, or a common `member_ids` on
`expense_groups`, `events`, `expenses` or `settlements`). Otherwise zero rows, with no "exists but
hidden" signal. Rate-limited per caller at 60 calls per hour (the [ADR 0013](./0013-membership-lifecycle.md)
§E pattern; its table holds uid and time only). It mutates nothing except that rate-limit table.

The scope is wider than strictly needed: someone who owes you nothing but shares any group can see
your _contacts_ methods. Narrowing it to "people with a non-zero balance with me" would put the
ledger in SQL, which spec D10 rejects as business logic in the database; the per-method visibility
choice is the user's control instead, and the Profile copy states the scope in plain words.

### 3. No user-supplied URLs

Pay links are built from a fixed, code-reviewed provider table (`src/domain/paymentMethods.ts`). A
user never supplies a URL and `other` is never linkified, so a member cannot turn "Pay me" into a
phishing link. External links open with `rel="noopener noreferrer"`. A link's amount is the debt's own
(ADR 0021) in its currency's decimals (ADR 0020: `1500JPY`, never `1500.00JPY`); none is built above
`MAX_AMOUNT` or below one unit.

### 4. Recording stays a separate act

Returning from a provider tab shows "Did you pay Ana 112.50 EUR?"; only the **Record payment** button
runs the existing B14 settlement insert. Nothing is recorded without that tap, and every Pay sheet
says "JustSplit doesn't process payments."

### 5. Fit with spec D10

Spec D10 enumerates the server-side functions by name (`batch_write`, `find_profile_by_email`,
`find_profiles_by_ids`). `find_payment_methods` is a lookup of the same family as
`find_profiles_by_ids` and creates or mutates no business row, so it stays within D10's intent, but
because D10 lists functions by name **this ADR amends D10's list to add it** (and
`payment_value_ok`, an immutable check helper).

## Alternatives considered

1. **Store methods in `profiles.preferences`.** Rejected: `profiles` is own-row and must never be
   widened (spec D10), so co-members could not read them.
2. **Payment integrations** (processors, wallets, pay-by-bank). Rejected: KYC, licences, fees and
   regional coverage; not proposed in the roadmap.
3. **Scope reads to people with a non-zero balance.** Rejected: needs the ledger in SQL (spec D10).
4. **Let users enter their own pay-link URL.** Rejected: phishing by construction.
5. **A SchemaMap collection** instead of a dedicated repo. Open (question 3); it would need no
   `extra` column.

## Consequences

**Positive** — fewer mistyped transfers; no money handled, no fees, no KYC; details visible only to
people the owner already shares something with, and only per method they opt in.

**Negative** — JustSplit stores sensitive data (an IBAN reveals the bank, a CLABE the bank and
branch); any co-member, not only a debtor, can read _contacts_ methods; provider URL formats can
change (a broken link degrades to Copy); legal confirmation is pending (question 4).

**Neutral** — account deletion removes the rows by cascade; F1's "include my payment details" toggle
reads only the viewer's own row and needs no part of section 2.

## Stakeholder Analysis

| Stakeholder                                   | Impact                                                                              | Mitigation                                                                                                                                                  |
| --------------------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Creditor (owner of the methods)               | Their bank details become readable by co-members for methods marked _contacts_.     | Default _Only me_ (question 2); per-method choice; scope stated in the Profile copy; immediate delete; cascade on account deletion; DB-level format checks. |
| Debtor                                        | Can pay accurately with Copy and pay links; recording stays explicit.               | "JustSplit doesn't process payments" on every sheet; the record step is a separate button.                                                                  |
| A co-member who owes nothing                  | Can read _contacts_ methods through any shared group, event, expense or friendship. | Stated scope; opt-in visibility; 60-per-hour rate limit; no list or search endpoint.                                                                        |
| An ex-partner still in a shared group         | Keeps read access to _contacts_ methods while the group is shared.                  | The owner can switch a method to _Only me_ or remove it at once.                                                                                            |
| Someone harvesting details across many groups | Could enumerate methods of many users.                                              | Rate limit, zero rows for non-co-members with no existence signal, no list endpoint.                                                                        |
| A would-be phisher in the group               | Could try to publish a fake pay link.                                               | Fixed URL templates; `other` never linkified; methods come only from the creditor's own row.                                                                |
| The owner (legal)                             | Displaying bank data in the EU and Mexico.                                          | Question 4 (counsel); the spec's position is that no payment is initiated.                                                                                  |

## Supersedes

None. **Amends** spec D10 ("Server-side code is limited to …") by adding `find_payment_methods` and
`payment_value_ok`. `profiles` stays own-row and unwidened.

## References

- Spec F4: [`../superpowers/specs/2026-11-29-f4-payment-details-design.md`](../superpowers/specs/2026-11-29-f4-payment-details-design.md)
  (§4 data model and RLS, §7 ethics, §11). The spec and the roadmap land on `inceptor` with PR #58;
  until it merges, these links resolve only on branch `docs/feature-specs-2026-12`.
- Roadmap: `docs/planning/2026-12-feature-roadmap.md` §4, §6 item 5
- Spec D10: `docs/superpowers/specs/2026-09-18-inceptor-migration-design.md`
- [ADR 0013](./0013-membership-lifecycle.md) (§E rate limit), [ADR 0014](./0014-settlements-ledger.md)
  (recording a payment), [ADR 0015](./0015-writes-require-a-connection.md)
- Issue #65
