# 0027 — An append-only `activity` audit table, written only by definer triggers

## Status

`Proposed`, awaiting owner decision. `risk:high` (plan issue F6b, Track F; phase 2 of F6). Amends
spec D10's server-code allowance. Nothing here is implemented. Phase 1 (F6a, a feed derived from rows
the viewer can already read) needs no schema and no ADR.

Open questions (spec F6 §11), none resolved:

1. **Phase 2 at all.** It amends spec D10 (an audit trigger). Without it the feed has no actor on
   edits and no deletes.
2. **Retention**: 2,000 rows per group and 400 days (proposed).
3. **Scrub `actor_id`** on account deletion. The spec places the hook in the deletion path of
   [ADR 0012](./0012-profile-and-account-settings.md); ADR 0012 as written does not describe an
   account-deletion path, so where the hook lives is part of this question.
4. **Comments on expenses**: out of scope; a separate user-written table with its own spec.

Date: 2026-11-29

## Context

Balances change and nobody can say why. Rows carry `created_by` and `updated_at` but not who
updated, and a deleted expense vanishes for everyone. Realtime delivers changes only as a cache
refetch, and a delete carries only the id (spec D10: no `replica identity full`). Shared money needs
an audit trail to be trusted.

Under RLS alone the client cannot write a trustworthy log: any client-written row is a claim by that
client, and a client that skips logging leaves no trace. Only the database sees every write with the
caller's identity. But spec D10 limits server-side code to the `updated_at` trigger, the guard
triggers, `batch_write`, `find_profile_by_email` and `find_profiles_by_ids`, "and nothing that
creates or mutates business rows".

## Decision

### 1. `activity` table (one migration under `db/migrations/`)

Columns: `id bigint generated always as identity`, `at`, `actor_id` (`auth.uid()` at write time),
`action` (`insert` | `update` | `delete`), `entity` (`expense` | `settlement` | `event` | `group`),
`entity_id`, `group_id`, `event_id`, `member_ids` (**old ∪ new** `member_ids` of the row), `summary`
jsonb. A GIN index on `member_ids` and an index on `(entity, entity_id, at desc)`. RLS enabled;
`insert`, `update` and `delete` revoked from `anon` and `authenticated`.

### 2. RLS

- **select**: `uid = any(member_ids)`.
- **No insert, update or delete policy.** The definer trigger is the only writer; clients cannot
  write, edit or erase an entry.
- `member_ids` = old ∪ new, so a person removed from a row in that very edit still sees that it
  happened, and the members of a deleted row see the deletion (from the delete's
  `old.member_ids`). Anonymous callers and non-members see nothing.

### 3. Writer: `log_activity()` triggers

One `after insert or update or delete` trigger on each of `expenses`, `settlements`, `events` and
`expense_groups`, calling `log_activity()` (`security definer`, `set search_path = public,
pg_temp`), which inserts one row. Only writes made with a JWT are logged (`auth.uid()` not null);
maintenance as `postgres` is not. A `batch_write` of N rows logs N entries. **The trigger never
raises**: it catches its own exceptions, so a logging failure cannot abort or lose a business write;
a logging gap is accepted and tested with failure injection.

### 4. `summary` is a whitelist, never the row

- Expenses: `description, amount, currency, date`; on update, `changed: { field: [old, new] }`
  restricted to `description, amount, currency, date, paid_by, split_type`, plus
  `splitsChanged: true` (never split contents).
- Settlements: `from_user_id, to_user_id, amount, currency`.
- Events and groups: `name`, plus `membersAdded` / `membersRemoved` id lists.
- Never notes, images, items or receipts. A test inserts a row with every column set and asserts the
  summary keys.

### 5. Retention without a scheduled job

Spec D10 forbids jobs, so the trigger itself prunes, in the same statement and bounded by an indexed
`limit`: the oldest entries for the same `group_id` (or the actor, for ungrouped rows) beyond 2,000,
and anything older than 400 days (question 2).

### 6. Data layer

The table joins the Realtime publication so the feed updates live. It has a **read-only** SchemaMap
entry: `batch_write` has **no** arm for it, and a test asserts the arm is absent. Reading is not a
write, so no `assertOnline()` applies.

### 7. The spec D10 amendment

**This ADR amends D10 to allow `log_activity()` and its four triggers**: a trigger that writes a
non-business, append-only audit row. It never creates or mutates business rows (expenses,
settlements, events, groups); it is the audit counterpart of the existing guard triggers. Nothing
else in D10 changes.

## Alternatives considered

1. **Phase 1 only** (derived feed: "created" from `created_at`/`created_by`, "was edited" with no
   actor, no deletes). Honest and cheap, and ships first as F6a; insufficient for "who changed or
   deleted this" (question 1).
2. **Client-written activity rows.** Rejected: an entry would be a claim by the writing client, and a
   client that skips it leaves no trace.
3. **`replica identity full` and Realtime payloads as the history.** Rejected: spec D10 chose not to
   enable it, and Realtime is delivery, not storage.
4. **A scheduled retention job.** Rejected: spec D10 forbids scheduled jobs.
5. **Logging the whole row.** Rejected: it would copy notes, receipts and split contents into a table
   with a different visibility (old ∪ new members).

## Consequences

**Positive** — the feed can say who added, edited or deleted what; entries cannot be forged or
erased by clients; deletes stop vanishing silently; storage is bounded.

**Negative** — one extra insert per business row change; D10 gains a second named exception (after
any accepted [ADR 0023](./0023-group-invite-links.md)); a person removed from a row keeps seeing
that row's later entries only up to the edit that removed them, and the whitelisted fields of rows
they once shared; after account deletion, `actor_id` remains a bare uid unless question 3 adds a
scrub (names stop resolving and render as "A former member").

**Neutral** — a logging gap is possible by design (the trigger never raises); maintenance writes
without a JWT are not logged.

## Stakeholder Analysis

| Stakeholder                            | Impact                                                                                                   | Mitigation                                                                                                            |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| The actor                              | Their adds, edits and deletes become visible, with the changed money fields, to every member of the row. | Overt and symmetric: every member sees the same feed, including their own actions; neutral wording; no read tracking. |
| Other members                          | Can see who changed what and when.                                                                       | The summary whitelist; no notes, images, items or split contents.                                                     |
| A member removed from a row            | Sees the edit that removed them, and earlier entries for rows they shared.                               | Intended (old ∪ new); documented here.                                                                                |
| A deleted account                      | `actor_id` and summaries remain; the name stops resolving.                                               | "A former member"; question 3 (scrub `actor_id` on deletion).                                                         |
| A person in a controlling relationship | An edit history could be used to police spending.                                                        | Money-relevant fields only; the same record for every member; retention bound.                                        |
| Everyone writing data                  | A trigger failure could block business writes.                                                           | The trigger catches its own exceptions; failure-injection test.                                                       |
| Future contributors                    | An audit trigger is a precedent for "just one more trigger".                                             | Section 7 limits it to non-business, append-only rows; any other trigger needs its own D10 amendment.                 |

## Supersedes

None. **Amends** spec D10 ("Server-side code is limited to …") by adding `log_activity()` and its
`after insert or update or delete` triggers on `expenses`, `settlements`, `events` and
`expense_groups`.

## References

- Spec F6: [`../superpowers/specs/2026-11-29-f6-activity-feed-design.md`](../superpowers/specs/2026-11-29-f6-activity-feed-design.md)
  (§4.2 data model and RLS, §4.3 account deletion, §8 risks, §11). The spec and the roadmap land on
  `inceptor` with PR #58; until it merges, these links resolve only on branch
  `docs/feature-specs-2026-12`.
- Roadmap: `docs/planning/2026-12-feature-roadmap.md` §4, §6 item 3
- Spec D10: `docs/superpowers/specs/2026-09-18-inceptor-migration-design.md`
- [ADR 0012](./0012-profile-and-account-settings.md) (profile and account settings), [ADR 0014](./0014-settlements-ledger.md)
  ("recorded a payment" wording), [ADR 0023](./0023-group-invite-links.md)
- Issue #65
