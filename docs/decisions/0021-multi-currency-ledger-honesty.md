# 0021 — Multi-currency ledger: settle in the debt currency, zero-sum cents, honest rate fallback

## Status

`Accepted` — `risk:high` (it changes how money owed is computed, suggested and recorded). Amends
[0014](./0014-settlements-ledger.md) (settlements "converted like any expense amount") and the exchange-rate
fallback of [0007](./0007-exchange-rate-provider.md) where it exists. No migration and no RLS change: nothing
about who may read or write a settlement changes; the `settlements.currency` column already exists.

Date: 2026-11-29 (plan B21d)

## Context

An audit of the money maths found four ways a correct-looking ledger ended up wrong for people who use more than one
currency:

1. **A stuck cent.** Balances were rounded per person, so with converted amounts they no longer summed to zero.
   Paying every suggested payment of a three-person event with USD and MXN expenses could leave `{a: 0.01, b: 0, c: 0}`:
   no suggestion existed to fix it and the event stayed at 99%.
2. **Phantom balances.** Settlements were recorded in the display currency and every row was re-converted at the current
   rate when read. A debt in MXN paid in USD at one rate left a residual after the rate moved, and the residual could
   change direction.
3. **A fabricated 1:1 rate.** With the API down, any pair outside a 32-entry table returned rate 1 (1000 KRW shown as
   1000 JPY), a successful response with rate 0 was accepted, and an expired real cache was discarded for the frozen table.
4. **A silent part payment.** In the payment dialog, changing the currency kept the typed number.

## Decision

1. **Zero-sum cents.** `ledger.roundBalancesZeroSum` rounds balances to cents so they still sum to zero; the leftover
   cent goes to whoever lost most to rounding, and half a cent or less counts as nothing (a +0.5/-0.5 residual
   would otherwise bounce between two people for ever). Single-currency scopes are unchanged. Suggested payments are
   whole cents.
2. **Settle in the debt currency.** When everything between two people (personal view) or in an event is in one currency
   that is not the display currency, the suggestion carries `native: {amount, currency}`. The dialog opens in it,
   saves exactly it, and a debt that is zero in its own currency is settled whatever a moved rate says. Mixed-currency
   debts still settle in the display currency; their rate-drift residual is not removed (see Consequences).
3. **Honest fallback.** `getExchangeRate` falls back, in order, to the stale cached table (marked `isFallback`), the frozen
   table (direct, inverse, or crossed through USD), and otherwise returns `null`. Non-finite and non-positive API rates are
   rejected. The display conversion exposes `unavailable` currencies, marks the view approximate, and the settlements
   page says those amounts are not converted. The ticker omits such pairs.
4. **Say what a number is worth.** When the payment currency differs from the debt's, the dialog shows what the typed
   amount is worth at today's rates against what is owed. It does not rewrite the number the user typed.

## Alternatives considered

- Pinning the exchange rate on each settlement at record time: exact for mixed debts too, but needs a schema field,
  a migration and a rate source we trust at write time. Left as a follow-up.
- A wider "settled" tolerance in `isSettledUp`: hides real one-cent debts in single-currency events.
- Auto-converting the amount when the currency changes: surprising, and the rate may be a fallback.

## Consequences

- A mixed-currency pair settled in the display currency can still show a small residual after a rate move.
- `getExchangeRate` and `fetchExchangeRate` can return `null`; callers must handle it (`useDisplayConversion` and the
  ticker do).

### Stakeholder Analysis

| Stakeholder                                  | Impact                                                                         | Mitigation                                                                               |
| -------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| People splitting in several currencies       | Events reach "Settled up"; a paid debt stays paid when rates move              | Zero-sum cents; payment recorded in the debt currency                                    |
| Someone viewing in another currency          | The suggested payment may be in a currency they did not pick                   | The dialog says so, shows the display equivalent, and the currency stays editable        |
| Someone offline or when the rate API is down | Sees unconverted amounts with a plain sentence instead of a made-up conversion | Stale-cache then USD-cross fallback keeps most amounts converted and flagged approximate |
| The other party of a debt                    | Both sides read the same native amount                                         | Pairwise rows are still the shared source for both people                                |
| Maintainers                                  | One more optional field on suggestions                                         | Typed; covered by unit tests                                                             |
