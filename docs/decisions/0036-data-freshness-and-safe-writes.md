# 0036 — Data freshness and safe writes

## Status

`Accepted`

Date: 2026-11-29

## Context

Plan B21f (risk:high). A resilience audit found four ways the app shows or writes data that is not true:

1. A Realtime socket that drops and reconnects delivers nothing for the time it was down. The adapter called `.subscribe()` with no status handler, so a list stayed stale until an unrelated event arrived, and settle-up suggestions were computed from it.
2. The expense edit form sent every field. Saving a stale form silently reverted another editor's change. Group member lists are rewritten whole, so two admins could drop each other's change.
3. `updateDocument` reports a row that is gone as `success: false`; three repos ignored it, so the form said "Expense saved" and then showed a 404.
4. Recording a payment generated its id per call, so a retry after a lost response recorded it twice and corrupted both people's balances.

## Decision

- **Recovery.** `RelationalSupabaseAdapter.listen()` passes a status callback to `subscribe()`. A SUBSCRIBED after an error, timeout or close refetches. `online` and `visibilitychange` (visible) also refetch, through `createDisposer`, removed on unsubscribe. Detail queries (`useExpense`, `useGroup`, `useEvent`) use `refetchOnWindowFocus/Reconnect: 'always'`; the app-wide defaults stay.
- **Not found.** `expenses`, `groups` and `friendships` `update()` throw `ExpenseNotFoundError`, `GroupNotFoundError` and `FriendshipNotFoundError` on `success: false`, as `events.update` already did. The expense form says the expense no longer exists and links back to the list.
- **Stale copies.** The expense form sends only the fields that changed (`diffExpensePatch`). `expenses.update` and `groups.update` accept `expectedUpdatedAt` and throw a typed conflict error when a fresh read shows a different `updatedAt`. The expense form and the member dialogs say the record changed and ask for a reload.
- **Idempotent creates.** The payment dialog, group form and event form take one id for their whole life and send it on every attempt. `create()` takes `{ id }`; if the insert fails and a row of that id made by the same caller exists, it is success. Settlements are immutable (no update policy), so a retry of an applied insert fails as a duplicate key and is reconciled by that read.
- **No migration.** Nothing here needs a schema change, and RLS stays the only authorization. The conflict check is a read followed by a write, not a server-side compare-and-set.

Rejected: a `version` column checked inside `batch_write` (a correct, atomic fix, but a migration and a cross-collection change; recorded as a follow-up), and `refetchOnWindowFocus: true` app-wide (it would refetch every enabled query on every tab switch).

## Stakeholder Analysis

- **People splitting money** (both sides of a ledger): are no longer shown stale balances after a reconnect, no longer get a duplicate payment from a flaky link, and are told when an edit did not save. A false "saved" and a duplicated payment are the harms removed.
- **Group admins editing members:** a concurrent member change is refused with an explanation instead of dropped. Residual risk: the read-then-write window is one round trip, so two near-simultaneous saves can still race.
- **The person who recorded a payment:** the dialog's id is fixed, so a retry returns their own row. Only the creator can reconcile a duplicate key, by the `createdBy` check; another user's row with a colliding id is not adopted. UUIDv4 ids make a collision negligible.
- **Operators:** slightly more reads (refetch on focus and reconnect for open detail pages, one extra read per guarded update). No budget or bundle change beyond a small helper.

## Consequences

**Positive** — lists and details catch up after sleep, tunnels and network switches; no false success; no double payments.

**Negative** — the conflict check can still race inside one round trip; a user who hits a conflict has to reload and redo the edit; focus refetch adds a few reads.

**Neutral** — `repos.*.update` gains an optional third argument; `create()` gains an optional id.

## Supersedes

None.

## References

- ADR 0014 (settlements ledger), ADR 0015 (writes require a connection)
- `src/lib/data/relational-adapter.ts`, `src/domain/expenseDiff.ts`, `src/lib/new-id.ts`
