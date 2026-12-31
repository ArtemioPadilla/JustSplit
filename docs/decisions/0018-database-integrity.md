# 0018 — Database integrity: admin-only group settings, constrained amounts, bounded profiles, hardened storage

## Status

`Accepted` — `risk:high` (plan B21a, migration `20260928000018_db_integrity.sql`).
Amends [0002](./0002-canonical-schema-and-rls.md) (guards and constraints),
[0005](./0005-supabase-storage-images.md) (bucket types, avatar visibility) and
[0006](./0006-registered-participants.md) (the "no directory" promise now holds for avatars).

Date: 2026-11-29

## Context

RLS decides who may write a row. Nothing decided what a row may say, and one guard was too
small. An audit of the running stack reproduced each of these as a signed-in user with the
publishable key:

1. **Any group member could rewrite the group.** `expense_groups_update` allows every member
   and `guard_expense_groups` gated only `member_ids`, `admin_ids` and `created_by`. A plain
   member renamed an admin's group, flipped its currency from MXN to JPY (which reinterprets
   every stored amount) and wrote `total_expenses`. Delete was already admin-only.
2. **`members[]` was unrelated to `member_ids`.** A member could show a phantom person or
   hide the admin in the member list. Authorization reads `admin_ids`, so this misled people
   without granting anything.
3. **Money was only checked by the app.** The API accepted `amount = -100`, `0`, and splits
   that sum to 5000 on an amount of 100, which drove the Settlements page to say "You owe
   Beto 107.81". It also accepted a 1,000,000-character description that broke the layout.
4. **`profiles.isAdmin` and `permissions` were self-writable**, and name/email/avatarUrl were
   unbounded. Nothing reads them for authorization today, so this is hardening.
5. **Storage.** The bucket allowed any `image/*` including SVG; opening an SVG's signed URL ran
   its script on the storage origin. Any signed-in user could list the `avatars/` folders,
   which is a directory of everyone with an avatar, and (with a pending friendship by uuid)
   resolve names.

## Decision

One migration, constraints added `NOT VALID` then `VALIDATE`d, existing rows normalised first.

- **Group settings are admin-only.** `guard_expense_groups` rejects (42501) a non-admin change to
  name, description, type, currency, settings, `total_expenses`, `extra` and `members`. Nothing in
  the app lets a non-admin do any of them (the members UI is admin-only; `total_expenses` is
  written as 0 on create and ignored). Edit rights now match delete rights. The currency is frozen
  for every writer, service role included (23514), once the group has an expense or settlement,
  through `group_has_rows()` (security definer, so it counts rows the caller cannot see, and
  answers only about the caller's own groups).
- **`members[]` equals `member_ids`**: a CHECK through the immutable `group_members_match_ids()`
  (once each, nothing extra, nothing missing). The old-vs-new part (non-admin cannot touch it) is
  the guard above. The member list UI keeps rendering `members[]`; it is now trustworthy.
- **Amounts and sizes.** `expenses.amount > 0`; splits are numbers `>= 0` summing to the amount
  within 0.01 (`expense_splits_valid()`; the app's splitter sums exactly, the tolerance is for other
  clients' rounding); `settlements.amount > 0`; description 1..200, notes <= 2000, tags <= 50,
  images <= 10, splits <= 200, member_ids <= 200, group name 1..100, description <= 500. The forms
  say these limits in plain words before the write.
- **Profiles.** A BEFORE trigger forces `isAdmin = false`, `permissions = []` on insert and keeps
  the old values on update whenever there is a JWT. The service role and postgres (no JWT) can
  still set them, which is how an admin is made. name <= 200, email <= 320, avatarUrl <= 2048.
- **Storage.** The bucket allows jpeg, png, webp and avif only. An expense holds at most 10
  receipt objects (the form allows 5; the slack covers replace-then-delete); replacing an existing
  path is always allowed. An avatar is readable by its owner and by people who share a group, an
  event, an accepted friendship, a received request or a visible expense with them
  (`shares_context_with()`); a request the reader _sent_ does not count.
- **Not changed:** `find_profiles_by_ids` still counts a pending request the caller sent, because
  the Sent requests list needs the recipient's name (ADR 0006 already accepts that a pending row
  reveals a registered user). The receipt gallery still opens the signed URL in a tab: with SVG
  refused at upload there is no active content to run, and forcing a download would hurt the
  common case.

## Stakeholder Analysis

| Stakeholder                                                               | Effect                                                                                                                                                                                                                            | Judgement                                                                                          |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Group admins                                                              | Keep every right; the currency can no longer be changed once money is recorded. Fixing a wrong currency needs a new group.                                                                                                        | Accepted: the alternative silently rewrites what everyone owes.                                    |
| Plain group members                                                       | Can no longer rename the group, change its settings or edit the member list. They still add expenses, settle and read everything they could.                                                                                      | Accepted: matches delete rights; nothing in the UI offered these.                                  |
| Members who relied on a wrong amount or forged split                      | Such rows are refused.                                                                                                                                                                                                            | Intended: forged balances are the harm being closed.                                               |
| People with existing data                                                 | A row that cannot be fixed without inventing money (amount <= 0, splits not summing) aborts the migration naming the constraint; it is never rewritten silently. Over-long text is cut, `members[]` is rebuilt from `member_ids`. | The owner decides on any aborted row before deploy (see notes).                                    |
| Users with an avatar                                                      | Strangers can no longer list or fetch it; friends, group and event mates still can. Someone who sent you a request cannot see yours until you accept.                                                                             | Closes the "directory" the privacy ADR promised.                                                   |
| Users uploading receipts                                                  | SVG and other non-raster types are refused; the app already converts to JPEG.                                                                                                                                                     | No visible change for normal use.                                                                  |
| A future Track D feature that lets plain members edit group-level `extra` | Must go through an admin or a security-definer function.                                                                                                                                                                          | A deliberate cost of "RLS is the only authority": more access is added on purpose, not by default. |
| Anyone auditing                                                           | Every rule is a constraint or trigger, so it holds for every client and for the service role (except the profile flags and the group guard's actor checks, which need a JWT).                                                     |                                                                                                    |

## Consequences

**Positive** — the database refuses forged balances, fabricated member lists, group takeover by a
plain member and SVG receipts; the avatar directory is closed; every rule has a test in
`src/tests/rls/db-integrity.test.ts`.

**Negative** — writers must keep `members[]` and `member_ids` in step (the app does; the RLS test
fixtures got a `membersFor()` helper). A currency typo on a group with rows needs a new group.

**Neutral** — the down migration drops every constraint, the trigger and the helpers and restores
the previous guard, policies and bucket types; the data normalisation is not reversed.

## Supersedes

None.

## References

- Migration `db/migrations/20260928000018_db_integrity.sql`; tests `src/tests/rls/db-integrity.test.ts`
- [0002](./0002-canonical-schema-and-rls.md), [0005](./0005-supabase-storage-images.md),
  [0006](./0006-registered-participants.md), [0013](./0013-membership-lifecycle.md)
