# 0024 — In-app reminder notes: one per pair per week, dismissible, an attestation by the sender

## Status

`Proposed`, awaiting owner decision. `risk:high` (plan issue F1c, Track F; optional phase 2 of F1).
Adds one table within spec D10's existing allowance; extends the attestation wording of
[ADR 0014](./0014-settlements-ledger.md) to reminders without changing ADR 0014. Nothing here is
implemented, and F1c is built only if the owner says yes (question 2).

Open questions (spec F1 §11), none resolved:

1. Footer text of shared messages: plain "Shared from JustSplit" (the spec's recommendation) or a
   link to `split.cybere.co`.
2. **Build F1c at all.** The spec recommends shipping F1a/F1b (share sheet, no schema) first and
   deciding on usage evidence.
3. Mute model: a per-sender mute (recommended) and/or a global off switch; and whether
   `dismissed_at` must be hidden from the sender at the database level (a view or column split) or
   only in the UI.
4. Arrow ("→") or "pays" in the sent text.
5. Cool-down length for the device-local reminder note (7 days proposed).

Questions 1, 4 and 5 belong to F1a/F1b and are listed because they share the spec's §11; this ADR
decides nothing about them.

Date: 2026-11-29

## Context

F1 phase 1 (F1a/F1b) lets a person share a settle-up summary or a reminder through the OS share
sheet. It needs no schema: every number comes from rows the viewer can already read, and JustSplit
sends nothing (spec D10 allows no Edge Functions and no scheduled jobs). A reminder sent that way
lives only in the recipient's messaging app.

F1c adds an optional **in-app** copy: the recipient sees a dismissible card on their dashboard
("Ana sent a reminder about the Lisbon trip · 112.50 EUR · Dismiss"). That needs a stored row
readable by the two parties, and a server-side rule against repeated reminders, which RLS alone
cannot express (a policy cannot count). Settle Up's automatic reminders are reported as spammy; the
design must make pressure structurally hard.

## Decision

### 1. `reminders` table (one migration under `db/migrations/`)

Columns: `id`, `from_user_id`, `to_user_id`, `group_id` (nullable, cascade with the group),
`event_id` (nullable, cascade with the event), `amount numeric(14,2) > 0` (the debt's own amount and
currency when it has one, ADR 0021, in that currency's decimals, ADR 0020), `currency char(3)`,
`message` (≤ 500 characters), `member_ids`, `dismissed_at`, `created_by`, `extra`, timestamps.
Constraints: `from_user_id <> to_user_id`; `member_ids = array[from_user_id, to_user_id]`.

**Rate limit as a unique index**: `reminders_one_per_pair_per_week` on `(from_user_id, to_user_id,
coalesce(group_id, ''), coalesce(event_id, ''), date_trunc('week', created_at at time zone 'UTC'))`.
One reminder per sender, recipient and scope per ISO week; a second is SQLSTATE `23505`, which the
island shows as "You already reminded Beto this week."

### 2. RLS

| Command | Policy                                                                                                                                                                                                                                                 |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| select  | `uid = any(member_ids)`                                                                                                                                                                                                                                |
| insert  | `created_by = uid` ∧ `from_user_id = uid` ∧ `member_ids = {from, to}` ∧ the spec D10 membership mirror: with `group_id`, both parties in the group's `member_ids`; with `event_id`, both in the event's; otherwise an accepted friendship between them |
| update  | `using uid = to_user_id`; `guard_reminders` rejects any change except `dismissed_at` from null to a timestamp                                                                                                                                          |
| delete  | `uid = from_user_id` (the sender can withdraw)                                                                                                                                                                                                         |

The table joins the `supabase_realtime` publication in the same migration (spec D10 rule), gets a
SchemaMap entry and a `batch_write` arm (the B5a tests pin both). The RLS suite covers member /
non-member / anonymous × every command, the weekly uniqueness, a recipient unable to change
`amount`, and a third party unable to insert a reminder naming two other users.

### 3. What a reminder means

`amount` is an **attestation by the sender**, like a settlement (ADR 0014 trust statement). The card
says "Ana says you owe 112.50 EUR" with "See balances", which opens the real ledger. It never says
"you owe".

### 4. Mute and dismiss

A per-sender mute is a recipient preference, `profiles.preferences.mutedReminderSenders: string[]`
(own-row, so a sender cannot read it; written through the ADR 0012 preferences merge). The
recipient's dashboard filters on it; the sender is never told. Dismissing sets `dismissed_at`, which
the sender's view does not render (question 3: whether to hide it at the database level too).

### 5. Writes and offline

`repos/reminders.ts` (`send`, `dismiss`, `withdraw`) starts every writer with `assertOnline()`;
the in-app option in the share dialog ("Also show it in JustSplit", off by default) reads
`useCanWrite()` ([ADR 0015](./0015-writes-require-a-connection.md)). The share-sheet path stays
available offline.

### 6. Fit with spec D10

The server-side code added is a `guard_reminders` BEFORE UPDATE trigger and a `batch_write` arm,
both kinds D10 already allows. No definer function, no job, no trigger that creates or mutates
business rows. **No amendment to spec D10.**

## Alternatives considered

1. **Share sheet only (F1a/F1b, no table).** The recommended first step; F1c is decided on usage
   evidence (question 2).
2. **Automatic or scheduled reminders.** Rejected: spec D10 forbids scheduled jobs, and automatic
   reminders are the pattern reviewers call spam (ethics items 2 and 3).
3. **A client-side cool-down only.** Kept for the share-sheet path (device-local, informative,
   never blocking), but insufficient for a stored, cross-device reminder: only the unique index is a
   server-enforced limit.
4. **Telling the sender they are muted, or showing read state.** Rejected: a social signal and a
   read receipt (ethics item 6).

## Consequences

**Positive** — a recipient can see a reminder where the balance lives; at most one per pair, scope
and week, enforced by the database; the recipient can dismiss or mute silently and the sender can
withdraw.

**Negative** — a new table, policy set and guard to maintain and test; the per-week limit uses UTC
week boundaries, so "this week" can differ by a day from the person's local week; the sender can
read `dismissed_at` through the select policy unless question 3 moves it out of reach.

**Neutral** — the share-sheet path cannot be rate-limited (it is the person's own messenger); this
ADR does not change that.

## Stakeholder Analysis

| Stakeholder                             | Impact                                                                              | Mitigation                                                                                                     |
| --------------------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Creditor (sender)                       | Can ask once per week per pair and scope inside the app, with a message they wrote. | The `23505` answer explains the limit; they can still share through their own messenger; they can withdraw.    |
| Debtor (recipient)                      | Sees "Ana says you owe …" on their dashboard.                                       | Dismiss and per-sender mute, both invisible to the sender; "says", never "you owe"; a link to the real ledger. |
| A partner in a controlling relationship | Reminders could be used to pressure.                                                | No automatic reminders, the weekly cap in the database, silent mute and dismiss, no "overdue" styling.         |
| Group admin                             | No new power; reminders inside a group require both parties to be members.          | The membership mirror in the insert policy.                                                                    |
| Third parties in the same group         | Cannot see reminders between two others.                                            | `member_ids` is exactly the pair; the select policy.                                                           |
| Future contributors                     | A stored nudge invites escalation features (repeats, read receipts).                | This ADR records them as rejected; tier-2 review for any change.                                               |

## Supersedes

None. **Amends** nothing in spec D10, ADR 0006, 0010, 0014 or 0015. Extends the ADR 0014 attestation
wording to reminders.

## References

- Spec F1: [`../superpowers/specs/2026-11-29-f1-share-summary-and-reminders-design.md`](../superpowers/specs/2026-11-29-f1-share-summary-and-reminders-design.md)
  (§3.6, §4.2, §11). The spec and the roadmap land on `inceptor` with PR #58; until it merges, these
  links resolve only on branch `docs/feature-specs-2026-12`.
- Roadmap: `docs/planning/2026-12-feature-roadmap.md` §4, §6 item 6
- Spec D10: `docs/superpowers/specs/2026-09-18-inceptor-migration-design.md`
- [ADR 0012](./0012-profile-and-account-settings.md) (preferences merge), [ADR 0014](./0014-settlements-ledger.md)
  (trust statement), [ADR 0015](./0015-writes-require-a-connection.md)
- Issue #65
