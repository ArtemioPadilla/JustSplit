# 0023 — Join a group by link: a group invite is an app invitation with a `group_id`

## Status

`Accepted` when the F2a PR merges. The owner gave the go-ahead for the post-launch plan on 2026-12-09
("Yo con todo"), and the F2a PR is the review point. `risk:high` (plan issue F2a, Track F). Amends spec
D10's server-code allowance, refines [ADR 0006](./0006-registered-participants.md), and builds on
[ADR 0032](./0032-invite-only-beta.md) (invite-only beta).

**Redesigned on 2026-12-09.** The 2026-11-29 draft proposed separate tables (`group_invites`,
`group_join_requests`), 128-bit `#<id>.<token>` links and three new definer functions. ADR 0032 has since
shipped `app_invites`, which already holds hash-only codes with expiry, use caps, revocation, a sign-up
gate, a preview and a quota. A group link built beside it would be blocked by that gate, because a
newcomer holding only a group token could not create an account. This ADR therefore reuses
`app_invites`.

Open questions resolved here (spec F2 §11):

1. **The D10 amendment is accepted**, with _direct_ mode only in v1.
2. **Defaults**: 7-day expiry (1, 7 or 30 days), 10 uses (1, 10 or 50). Approve mode is deferred to a
   follow-up (F2e). It needs a request table and a deciding function, and couple/household kinds (Track
   D) do not exist yet.
3. **Placeholder members stay out.** ADR 0006 holds.
4. **Groups only.** A trip invites through its group.
5. **No read-only browser view without an account.**

Date: 2026-12-09 (draft 2026-11-29)

## Context

Adding someone to a group takes four steps today:

1. They create an account out of band. Under ADR 0032, that also means getting an invitation.
2. An admin finds them by exact confirmed e-mail.
3. The admin sends a friend request and waits for it to be accepted.
4. Only then can the admin add them, because `guard_expense_groups` requires every added member to be
   an **accepted friend of the acting admin** (spec D10, ADR 0018).

A link cannot work under RLS alone: the joiner is neither a member nor a friend. So a definer function
must check a secret and perform the join. Every competitor surveyed in the roadmap lets a group be
joined from a link.

## Decision

### 1. Data: one column on `app_invites`

- `app_invites.group_id text null references expense_groups(id) on delete cascade`.
- A row with a `group_id` is a **group link**. Everything ADR 0032 built applies to it unchanged:
  - the 80-bit Crockford code, of which only `sha256` is stored;
  - expiry of at most 30 days;
  - `uses <= max_uses` (the CHECK);
  - revocation, which only goes `null → now()`;
  - the **Before User Created hook**. A group code is a valid sign-up pass and spends one use;
  - the creator's **quota**. A group link counts as one live invitation;
  - `preview_app_invite`;
  - `/invites`.
- Group links differ from plain invitations in three ways:
  - `max_uses` may be 1–50; a plain invitation stays at exactly 1;
  - they are never locked to one address;
  - only a **group admin** may mint, see or turn them off.
- `group_id` is immutable (`guard_app_invites`).
- `group_join_attempts(user_id, at)` is a closed table that counts failed joins per caller, following
  the ADR 0013 §E pattern.

### 2. RLS (`app_invites`)

| Operation | Rule                                                                                                                                                                                          |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| select    | own rows, **or** `group_id is not null ∧ is_group_admin(group_id)`                                                                                                                            |
| insert    | `created_by = uid`, `uses = 0`, not revoked, expiry ≤ 30 days, and either (`group_id is null ∧ max_uses = 1`) or (`group_id` set ∧ `max_uses` 1–50 ∧ unlocked ∧ caller is that group's admin) |
| update    | the same visibility as select. `guard_app_invites` still allows only `revoked_at` (once) and `label`                                                                                          |
| delete    | none                                                                                                                                                                                          |

`is_group_admin(gid)` is a definer helper, the counterpart of `is_group_member`.

### 3. The join: `invite_add_member` and two callers (the spec D10 amendment)

**`invite_add_member(group, user, invited_by)`** is not executable by any client. It locks the group
row, then:

- refuses a group that is gone (`invalid`);
- refuses a member (`already_member`);
- refuses a full group (`group_full`, at 50 = `MAX_GROUP_MEMBERS`);
- otherwise, in one statement, appends the user to `member_ids` and to `members[]` as
  `{userId, displayName (profiles.name), role: 'member', joinedAt, invitedBy}`.

Two callers check the invitation first:

- **`claim_app_invite()`**, already called once after the first session. For each newly claimed
  redemption it now does one of two things:
  - a **group** link adds the user to the group. It does **not** befriend the inviter: co-members are
    not friends (ADR 0006);
  - a plain invitation befriends the inviter, as ADR 0032 already does.

  The result gains `group_id` and `group_name` when the newest redemption was a group link and the
  user is in that group. That is how the sign-up flow lands the newcomer inside the group.

- **`join_group_with_invite(code)`**, for someone who already has an account. It returns one of these
  statuses: `joined`, `already_member`, `expired`, `revoked`, `used_up`, `group_full`, `invalid` or
  `rate_limited`.
  - An unknown code, a plain (non-group) code and an unconfirmed caller are all `invalid`, and each one
    counts as a failure.
  - Past **30 failures an hour** the caller is `rate_limited`.
  - A code the caller already spent at sign-up joins without spending a second use.
  - Otherwise it spends one use under the invitation's row lock and records the redemption.

**Passing the guards.** Both guards see the caller's JWT inside a definer function. Each gets a
transaction-local flag (`set_config(…, true)`) that only these functions set, and accepts exactly one
change:

| Guard                  | Flag value              | The one change it accepts                                                                                                                                    |
| ---------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `guard_expense_groups` | `'<group id>:<caller>'` | The caller appended to `member_ids`, plus one trailing `members[]` entry for the caller with `role: 'member'`. No other column changes, `admin_ids` included |
| `guard_app_invites`    | the row id              | `uses + 1`, nothing else                                                                                                                                     |

PostgREST offers no way to set a GUC. Even if a client could set the flag, the only id it admits is the
caller's own, and RLS already hides the group row from a non-member. The RLS suite sets the flag by
hand and asserts that a member still cannot add someone else.

`preview_app_invite` gains `kind` (`app` or `group`), `group_name` and `member_count`. It never returns
member names, ids or amounts. `my_invites()` gains `group_id` and `group_name`. For a group link its
`joined` list names the redeemers who are still members of the group, rather than friends.

### 4. Why this is still authorization, and what it never does

Spec D10 limits server-side code to authorization triggers, `batch_write` and the profile functions:
"nothing that creates or mutates business rows". ADR 0032 already added `claim_app_invite`, which
creates a friendship. **This ADR adds `invite_add_member` and `join_group_with_invite` to that list**, on
these grounds:

- **It is a capability check.** It is the server-side half of checking possession of a code that a
  group admin minted.
- **The only mutation is one an admin could make directly.** It replaces exactly one rule. The old
  rule: "a new member must be an accepted friend of the acting admin". The new rule: "a new member
  holds an admin-minted code that is unexpired, unrevoked and not used up".
- **What it never does:**
  - creates a friendship;
  - writes an expense, settlement or event;
  - grants an admin role;
  - shares past rows. Spec D9 holds: the joiner sees nothing written before joining until an admin
    re-shares (F2d).

### 5. The link and the page

The link is `https://split.cybere.co/join/#<code>`. The code sits in the **fragment**, which browsers
never send to a server.

`/join/` is a static page with one `client:only` island. It moves the code to `sessionStorage`, strips
the fragment from the URL, and shows the preview card. What happens next depends on the visitor:

- **Signed out.** The page offers "Create account to join", which uses the same code as the sign-up
  invitation (the ADR 0032 sign-up flow). It also offers "I have an account".
- **Signed in.** The page offers "Join <group>".

Every write starts with `assertOnline()` and every control reads `useCanWrite()` (ADR 0015). The page
is F2b; the admin dialog and Members list are F2c.

## Alternatives considered

1. **Separate `group_invites` / `group_join_requests` tables with 128-bit tokens (the 2026-11-29
   draft).** Rejected. It duplicates `app_invites`, and a newcomer could not pass the ADR 0032 sign-up
   gate. Fixing that would need the hook to understand a second token format.
2. **Group links outside the quota.** Rejected for the beta. An admin could mint links worth hundreds
   of sign-ups. The quota (default 5 live, raised per person by the owner) keeps growth "friends and
   family first". When the beta ends (hook off), the quota still bounds link spam.
3. **Approve mode now.** Deferred to F2e (see open question 2).
4. **Friendship on join.** Rejected. Friendship is a separate, consented relationship (ADR 0006) and
   would widen who can create ungrouped expenses with the joiner.
5. **Placeholder members.** Rejected (ADR 0006).
6. **A public read policy for previews.** Rejected. The definer preview returns only the group name,
   the inviter and the member count.

## Consequences

**Positive**

- One link replaces up to 15 friendships.
- The same link works for people with and without an account.
- No second token system, gate or quota to keep in sync.
- Admins control expiry, use cap and revocation.
- The code never reaches a server log; the database stores only its hash.

**Negative**

- `guard_expense_groups` and `guard_app_invites` each gain a flag-gated branch that must stay narrow.
  This is mitigated by exact-change checks, an RLS suite over every status, and mutation-check mutants:
  "flag admits anyone", "a join spends nothing", "joiner made admin", "group size unchecked" and the
  status branches.
- A group link spends its creator's quota.
- `/join/` must be in the Supabase auth redirect allowlist (owner action, runbook).

**Neutral** — co-members who are not friends can share group expenses but not ungrouped ones.

## Stakeholder Analysis

| Stakeholder                            | Impact                                                                                                                         | Mitigation                                                                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Group admin                            | Mints, shares and turns off links, and sees who joined through each one. A link posted publicly works until expiry or use cap. | Expiry of at most 30 days; at most 50 uses; quota; any admin of the group can turn it off; `invitedBy` on the member entry.      |
| Invitee                                | Sees the group name, the inviter and the member count before joining. Joining shows their name and photo to members.           | The preview says so before the button. "Not now" is as prominent as "Join". They can leave afterwards (ADR 0013).                |
| Existing members                       | A new co-member appears and can add group expenses with them. No friendship is created.                                        | Visible in Members. No past expense is shared and no balance changes on join.                                                    |
| A stranger holding a forwarded link    | Can join the group.                                                                                                            | Use cap, expiry and revocation. They see nothing written before joining. Approve mode follows in F2e.                            |
| Someone guessing codes                 | Could try to brute-force a link.                                                                                               | 80-bit codes, hash-only storage, 30 failed joins per hour per caller, the global preview limit, and `invalid` for every failure. |
| A person in a controlling relationship | Could be pressured into joining a group.                                                                                       | Joining is the invitee's own act, and they can leave (ADR 0013).                                                                 |
| Owner (beta)                           | Group links are a growth channel.                                                                                              | They spend the creator's quota like any invitation. The owner can set a quota to 0.                                              |
| Future contributors                    | Flag-gated guard branches are a tempting precedent.                                                                            | §3 states the exact change each flag admits. Any new one needs its own ADR and RLS suite.                                        |

## Supersedes

The 2026-11-29 draft of this ADR. **Amends** spec D10 by adding `invite_add_member` and
`join_group_with_invite`. **Refines** [ADR 0006](./0006-registered-participants.md): a registered user
may become a group member by redeeming that group's link, without a friendship. **Extends**
[ADR 0032](./0032-invite-only-beta.md): an invitation may carry a group.

## References

- Spec F2: [`../superpowers/specs/2026-11-29-f2-invite-by-link-design.md`](../superpowers/specs/2026-11-29-f2-invite-by-link-design.md)
  (amended 2026-12-09, §12)
- Migration `db/migrations/20260928000022_group_invite_links.sql`; RLS suite `src/tests/rls/group-invite-links.test.ts`
- [ADR 0013](./0013-membership-lifecycle.md) (§E rate limits, lifecycle), [ADR 0015](./0015-writes-require-a-connection.md),
  [ADR 0018](./0018-database-integrity.md), [ADR 0032](./0032-invite-only-beta.md)
