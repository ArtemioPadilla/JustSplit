# F4 — "How to pay me": payment details on settle-up — Design spec

**Status:** proposed (2026-11-29) · **Owner:** @ArtemioPadilla · **Roadmap:** `docs/planning/2026-12-feature-roadmap.md` (rank **4 of 9**) · **Track:** F (issue ids `F4a`…) · **Depends on:** F1 for the "include my payment details" toggle (F4a works without it)

> Design only; no application code changed. JustSplit never moves money: this feature shows
> where to send it.

## 1. Problem and evidence

The last step of every settle-up is "how do I pay you?". It means asking for an IBAN, a CLABE, a
PayPal.me or a Revolut tag in a chat, then copying digits by hand, which invites typos and wrong
transfers. Then the debtor must remember to come back and **Record payment** (ADR 0014).

- **Original product docs.** The feature matrix lists "Payment integration (PayPal/Venmo)" (Should Have),
  "Direct payments without intermediaries (CoDi or bank transfer)" (Should Have) and "KYC on card payment"
  (Must Have, *if* card payments are processed). The roadmap's Q2 2026 item "integration with payment
  platforms" never shipped.
- **Competitors** (roadmap §2). Splitwise: settle via PayPal/Venmo/Splitwise Pay (US) and pay-by-bank (UK).
  Tricount: bunq payment requests. Settle Up and Splid: none to speak of. Integrations are regional and
  bring KYC, licences and fees.
- **The cheap, honest 80 %.** A person saves their own handles once. Anyone settling with them sees
  them with **Copy** buttons and well-formed pay links (amount pre-filled where the provider supports
  it). No processor, no KYC, no fees, no money held. That is what "direct payments without
  intermediaries" means for a static app.

## 2. User stories

1. As a **creditor**, I want to save my PayPal.me, Revolut, IBAN or CLABE once, and choose who can
   see each, so people can pay me without asking.
2. As a **debtor**, on the settle-up row I want "Pay Ana", with Ana's methods, the amount, a copy button
   and, where possible, a link that opens the provider with the amount filled in.
3. As a **debtor** coming back from my banking app, I want a prompt "Did you pay Ana 112.50 EUR?" that
   records the payment if I confirm, and nothing if I don't.
4. As a **privacy-conscious** user, I want my bank details visible only to people I actually share
   expenses with, never to the whole app, and I want to remove them any time.
5. As a **trip** member abroad, I want an IBAN validated before I copy it, so a typo is caught.

## 3. UX flow

### 3.1 Profile → "How people can pay you"

A list editor in the Profile island. **Add a method** opens a picker of providers, each with its own
validated field:

| Kind | Field | Validation | Pay link (amount when supported) |
|---|---|---|---|
| PayPal.me | handle | `^[A-Za-z0-9]{1,20}$` | `https://paypal.me/<h>/<amount><CUR>` |
| Revolut | revtag | `^[a-z0-9._]{3,32}$` | `https://revolut.me/<h>` (amount not supported, so copy it) |
| Wise | handle | `^[a-z0-9]{3,32}$` | `https://wise.com/pay/me/<h>` |
| Venmo (US) | username | `^[A-Za-z0-9_-]{5,30}$` | `https://venmo.com/u/<h>` |
| Monzo (UK) | username | `^[a-z0-9]{3,30}$` | `https://monzo.me/<h>/<amount>` |
| IBAN | IBAN + holder name | ISO 13616 mod-97 | none (copy, grouped by 4) |
| CLABE (MX) | 18 digits + holder | CLABE check digit | none (copy) |
| Pix (BR) / UPI (IN) | key / VPA | format check | UPI: `upi://pay?pa=…&am=…&cu=INR` |
| Other | free text (≤ 120 chars) | none | **never linkified** |

Each method has a **Who can see this** choice: *Only me* (useful for the share text only) or *People I
share expenses with* (default for new methods: *Only me*; owner decision §11.2). Reordering sets the
first method shown.

The provider list and the URL templates are a **fixed, code-reviewed table** (`src/domain/paymentMethods.ts`). A
user can never supply a URL, so a malicious member cannot turn "Pay me" into a phishing link.

### 3.2 Settle-up row (debtor side)

The suggestion row "You → Ana · 112.50 EUR" gains **Pay Ana**, which opens a sheet:

```
Pay Ana 112.50 EUR
Ana shared these ways to be paid:
  PayPal   paypal.me/anaruiz          [Open PayPal ↗]  [Copy]
  IBAN     ES91 2100 0418 4502 0005 1332  (Ana Ruiz)   [Copy]
Amount     112.50 EUR                                  [Copy]
JustSplit doesn't process payments. Check the details with Ana if anything looks unfamiliar.
                                            [I've paid: record payment]
```

- The amount is the debt's own (`PairwiseSuggestion.native` when the debt is in one currency, ADR 0021), in
  that currency's decimals (`decimalsFor`, ADR 0020: `paypal.me/<h>/1500JPY`, not `1500.00JPY`). No link is
  built above `MAX_AMOUNT` or below one unit (`payLink` returns null and the sheet shows Copy only).
- **Open PayPal ↗** opens in a new tab (`rel="noopener noreferrer"`). On `visibilitychange` back to the
  page the sheet shows "Did you pay Ana 112.50 EUR? [Record payment] [Not yet]". **Record payment** runs
  the existing B14 settlement insert, pre-filled with method = the provider. Nothing is recorded without the tap.
- No methods shared: "Ana hasn't added payment details. Ask Ana how to pay." (with F1's **Share what I owe**).

### 3.3 In shared text (with F1)

F1's toggle *Include my payment details* appends the viewer's **own** methods (any visibility, since
the viewer is the one sending them): `Pay me: paypal.me/anaruiz/112.50EUR · IBAN ES91 … (Ana Ruiz)`.
This path reads only the viewer's own row and needs none of §4.2.

## 4. Data model and RLS

### 4.1 `payment_methods` table, own-row (`risk:high`)

`profiles` is the hub's file copied verbatim, own-row, and must never be widened (spec D10), so payment
details get their own table instead of `profiles.preferences`:

```sql
create table public.payment_methods (
  id          text        primary key,
  user_id     uuid        not null references auth.users (id) on delete cascade,
  kind        text        not null check (kind in ('paypal','revolut','wise','venmo','monzo','iban','clabe','pix','upi','other')),
  value       text        not null check (char_length(value) between 1 and 120),
  holder      text        check (char_length(holder) <= 80),
  visibility  text        not null default 'private' check (visibility in ('private','contacts')),
  position    smallint    not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index payment_methods_user_idx on public.payment_methods (user_id);
alter table public.payment_methods enable row level security;
```

Policies: select/insert/update/delete all `user_id = (select auth.uid())` (own-row; `with check` the
same). Format validation is also done in Postgres (`check` per kind via a small immutable function
`payment_value_ok(kind, value)`, mod-97 for IBAN) so a crafted client cannot store a malformed IBAN.
No Realtime needed (own-row; the Profile island refetches).

Not a SchemaMap collection: like `profiles`, it is reached through a small dedicated repo using the
data layer's raw client inside `src/lib/data/` only. (Owner decision §11.3: add it to the SchemaMap
instead, which needs no `extra` column. The repo stays the only caller either way, and CLAUDE.md rule 7 holds.)

### 4.2 Reading someone else's methods: `find_payment_methods(p_user_id text)`

`security definer`, `stable`, `set search_path = public, pg_temp`; revoke from `public, anon`, grant to
`authenticated`. Returns `kind, value, holder, position` of `p_user_id`'s methods with
`visibility = 'contacts'`, **only when** the caller and `p_user_id` share at least one row: the same
relationship test `find_profiles_by_ids` already uses (friendship `users`, or a common `member_ids`
on `expense_groups`, `events`, `expenses`, `settlements`). Otherwise it returns zero rows, with no
"exists but hidden" signal. It is rate-limited with the ADR 0013 §E pattern (60 per hour per caller) so a
member of many groups cannot harvest at scale.

The scope is wider than strictly needed (someone who owes you nothing can see your shared IBAN if you
share any group). Narrowing it to "only people with a non-zero balance with me" would need the
ledger in SQL. That is rejected as business logic in the database (spec D10), and the visibility
choice is the user's control instead. The Profile copy says exactly this: "visible to anyone you share
a group, event, expense or friendship with."

**Spec D10 relationship**: this is a profile-lookup function of the same family as
`find_profiles_by_ids`. It mutates nothing (beyond the rate-limit table), so it fits the existing allowance.
Proposed ADR 0026 records it.

## 5. Offline behaviour

- Adding, editing, reordering and removing methods are writes: blocked and described offline, with
  `assertOnline()` in `repos/paymentMethods.ts`.
- The Pay sheet reads through TanStack Query, so cached methods render offline with "as of" when
  stale. **Copy** works offline. Opening a provider link offline simply fails in the new tab.
- **Record payment** follows the existing B14 offline rule (blocked, never queued).

## 6. Accessibility

- Each method row reads as one sentence: "PayPal, paypal.me slash anaruiz". IBANs are rendered in
  groups of four for sighted users, with an `aria-label` reading the characters without spaces
  replaced by pauses (owner-tested with VoiceOver and NVDA in the B18 manual pass).
- Copy buttons: "Copy Ana's IBAN". A single polite "Copied" announcement.
- External links state "(opens PayPal in a new tab)" in their accessible name.
- The "Did you pay?" prompt appears inline (not a modal steal of focus) and is announced politely.
- Validation errors are tied with `aria-describedby` and say what is wrong ("This IBAN's check digits don't
  match. Check for a typo").

## 7. Ethics review

| # | Item | Answer |
|---|---|---|
| 1 | Intent | Makes paying back **accurate and quick** for debtors and creditors alike. JustSplit takes no fee and holds no money. |
| 2 | No deception | "JustSplit doesn't process payments" on every Pay sheet. Recording a payment is always a separate, explicit tap. Visibility defaults to *Only me*. |
| 3 | Asymmetric persistence | The "Did you pay?" prompt appears once per sheet opening, never again unasked. |
| 4 | Borrowed credibility | No "verified" or "secure" badges. Provider logos are text labels, not trademarks implying partnership. |
| 5 | Emotional cues | None. |
| 6 | Surveillance | We do not record link clicks or whether a payment happened outside the app. The rate-limit table holds uid + time only. |
| 7 | Vulnerable groups | Bank details are sensitive and could enable fraud or stalking (an IBAN reveals the bank, a CLABE the bank and branch). Hence opt-in per method, a scope stated in plain words, rate limiting, no full-text search over methods, and deletion is immediate (cascade on account deletion). |
| 8 | Unintended outcomes | *Phishing via a fake "pay me" link*: impossible by construction (fixed URL templates; "other" never linkified). *A group member impersonating the creditor*: methods come from the creditor's own row only. *Wrong transfer from a typo*: validation and Copy. |

Tier 2 for F4a/F4b (`risk:high`: new table + definer function, sensitive data).

## 8. Risks

| Risk | Mitigation |
|---|---|
| Provider URL formats change | One table, unit-tested, with links reviewed by hand each quarter; a broken link degrades to Copy |
| Regional providers missing | "Other" free text covers them; new kinds are add-only migrations to the `check` list |
| Harvesting by a member of many groups | Rate limit, opt-in visibility, no list endpoint |
| Legal: showing bank data is not a payment service | It is user-published contact data, stored under the same retention as the profile. Owner to confirm with counsel for the EU (PSD2 does not apply when no payment is initiated) |

## 9. Acceptance criteria

1. A user adds a PayPal and an IBAN. An invalid IBAN is rejected by the form **and** by the DB check.
2. A co-member with a balance sees only the *contacts* methods. A non-co-member gets zero rows from
   `find_payment_methods`. Anon cannot call it.
3. The Pay sheet builds the PayPal link with the amount and currency. The Copy buttons copy exactly the
   value and the amount.
4. Returning from the provider tab shows "Did you pay…?", and only the button records a settlement.
5. F1's toggle appends the viewer's own methods, including *Only me* ones (the sender's own choice).
6. The RLS suite: own-row on every command; definer function scope and rate limit; account deletion
   cascades.
7. Offline: methods render from the cache, writes are blocked, Copy works.
8. axe, overflow and invariants pass; `npm run check` is green with no budget raised.

## 10. Implementation plan (issues)

### F4a. Migration + ADR 0026: `payment_methods`, `find_payment_methods` (`risk:high`, `tdd-tier:strict`)
- [ ] Table, own-row policies, `payment_value_ok`, function, rate-limit table, grants; down section
- [ ] ADR with Stakeholder Analysis (creditor, debtor, co-member who owes nothing, ex-partner still in a
      group); RLS suite cases (§9 item 6)

### F4b. Domain + repo (`tdd-tier:strict`)
- [ ] `src/domain/paymentMethods.ts`: the provider table, validators (IBAN mod-97, CLABE), `payLink(kind,
      value, amount, currency)`, `formatForDisplay`; tests with real-format fixtures
- [ ] `repos/paymentMethods.ts` (`list`, `save`, `remove`, `reorder`, `forUser`), writers with `assertOnline()`

### F4c. Profile editor + Pay sheet + "Did you pay?" prompt
- [ ] Profile section; `PaySheet` (`LazyDialog`) on debtor rows; visibility-change prompt wired to the B14
      record flow; F1 toggle (if F1 merged)
- [ ] `/showcase`: `PaymentMethodRow`, `PaySheet`; `test:live` walk; help page section
- [ ] Acceptance: §9 items 1, 3–5, 7, 8

## 11. Decisions for the owner

1. **Ship at all, and which providers** for v1 (proposed: PayPal, Revolut, Wise, IBAN, CLABE, Other;
   Venmo/Monzo/Pix/UPI as add-ons).
2. **Default visibility** for new methods: *Only me* (recommended) or *People I share expenses with*.
3. **SchemaMap or dedicated repo** for `payment_methods`.
4. **Legal review** of displaying bank details in the EU and Mexico.
