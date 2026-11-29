# 0023 — Join a group with an admin-minted invite link, through definer functions

## Status

`Proposed`, awaiting owner decision. `risk:high` (plan issue F2a, Track F). Amends spec D10's
server-code allowance and refines [ADR 0006](./0006-registered-participants.md). Nothing here is
implemented.

Open questions (spec F2 §11), none resolved:

1. Accept the spec D10 amendment (a definer function that adds a member on a valid token). Without
   it the only option is "every link click becomes a join request an admin approves" through
   `decide_join_request`, which is still a definer function, so the amendment is needed either way;
   the choice is only whether _direct_ mode exists.
2. Defaults: 7-day expiry, 10 uses, _direct_ for friends/trips and _approve_ for couple/household.
3. Placeholder (not-yet-registered) members: keep ADR 0006 (the spec's recommendation) or open a
   separate `risk:high` spec for claimable placeholders.
4. Event invites: v1 is groups only; an ungrouped event cannot get a link.
5. A read-only browser view without an account: rejected by the spec (a bearer link to financial
   data is a different risk class); to be confirmed.

Date: 2026-11-29

## Context

Adding someone to a group today takes four steps: they create an account out of band; an admin finds
them by exact confirmed e-mail (`find_profile_by_email`, ADR 0006, 30 lookups per hour by
[ADR 0013](./0013-membership-lifecycle.md) §E); the admin sends a friend request and waits for it to
be accepted; only then can the admin add them, because the `expense_groups` policies and
`guard_expense_groups` require every added member to be an **accepted friend of the acting admin**
(spec D10). For a six-person trip that can mean 15 friendships before the first expense. The
original requirements ask for "a shareable link"; every competitor surveyed in the roadmap except
JustSplit lets a group be joined from a link.

A link cannot work under RLS alone. The joiner is by definition neither a member nor a friend, so no
policy lets them read the group or add themselves. Either a definer function checks a secret and
performs the join, or an admin acts after every click (which also needs a definer function to create
the request row the joiner cannot insert).

## Decision

### 1. Tables (one migration under `db/migrations/`)

- **`group_invites`**: `id` (not secret), `group_id` (cascade with the group), `token_hash`
  (`encode(sha256(token), 'hex')`), `join_mode` (`direct` | `approve`), `expires_at` (at most 30 days
  after `created_at`), `max_uses` (1–50, default 10), `uses` (default 0), `revoked_at`, `created_by`,
  `extra`, timestamps. At most 20 active links per group, enforced by the guard trigger.
- **`group_join_requests`** (approve mode only): `group_id`, `invite_id`, `user_id`, `status`
  (`pending` | `approved` | `declined`), `member_ids` (the group's admins at request time ∪ the
  requester), unique `(group_id, user_id)`.
- **`invite_attempts(uid, at)`**: the per-caller rate-limit table, the ADR 0013 §E pattern.

### 2. RLS

| Table                 | select                                    | insert                                                                         | update                                                                                                                              | delete                                             |
| --------------------- | ----------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `group_invites`       | the caller is in the group's `admin_ids`  | `created_by = uid` ∧ caller in `admin_ids` ∧ `uses = 0` ∧ `revoked_at is null` | the group's admins; `guard_group_invites` allows only `revoked_at` null → `now()` (`uses` changes only inside the definer function) | none (revoke instead; rows cascade with the group) |
| `group_join_requests` | `uid = user_id` ∨ `uid = any(member_ids)` | **none for `authenticated`**; only `redeem_group_invite` inserts               | none; only `decide_join_request` changes `status`                                                                                   | `uid = user_id` (withdraw)                         |

`group_invites` gets a SchemaMap entry and a `batch_write` arm. `group_join_requests` is read
through the adapter and never written by it: no `batch_write` arm, and a test asserts the arm is
absent.

### 3. The token

128 random bits from `crypto.getRandomValues`, generated on the admin's device. The database stores
only its SHA-256, so a leaked row or backup cannot be turned into a working link and an admin cannot
re-display a link (they create a new one). The link is
`https://split.cybere.co/join/#<inviteId>.<token>`: the secret is in the **fragment**, which browsers
never send to a server, so Cloudflare Pages logs, `Referer` and analytics never see it. `/join/` is
a static page with one `client:only` island that moves the fragment to `sessionStorage` and strips it
from the URL.

### 4. Three `security definer` functions (the spec D10 amendment)

Each sets `search_path = public, pg_temp`, revokes execute from `public, anon`, grants it to
`authenticated`, and is rate-limited per caller at 30 calls per hour (the ADR 0013 §E pattern: an
advisory lock and the `invite_attempts` table).

- **`preview_group_invite(p_invite_id, p_token)`** returns `group_name, inviter_name,
member_count, expires_at, join_mode, status` (`ok | expired | revoked | used_up | invalid |
already_member`). Never member names, ids or amounts. A wrong token answers `invalid`, exactly like
  an unknown id.
- **`redeem_group_invite(p_invite_id, p_token)`**, one transaction: lock the invite
  (`select … for update`); recheck the hash, `revoked_at is null`, `now() < expires_at`,
  `uses < max_uses`, caller not already a member. _Direct_: append the caller to `member_ids` and a
  `members[]` entry (`role: 'member'`, `joinedAt`, `invitedBy` = the invite's creator), then
  `uses + 1`. **`admin_ids` is never touched** ([ADR 0015](./0015-writes-require-a-connection.md) §5).
  _Approve_: insert a `group_join_requests` row, then `uses + 1`. Returns `{ status, group_id }`.
- **`decide_join_request(p_request_id, p_approve)`**: the caller must be in the group's current
  `admin_ids`. Approve performs the direct-mode update and sets `status`; decline only sets `status`.

### 5. Why this is still authorization, and what it never does

Spec D10 limits server-side code to the `updated_at` trigger, the guard triggers, `batch_write`,
`find_profile_by_email` and `find_profiles_by_ids`, "and nothing that creates or mutates business
rows". `redeem_group_invite` and `decide_join_request` mutate `expense_groups.member_ids`. **This
ADR amends D10 to add these three functions to that list**, on these grounds:

- They are the server-side half of a capability check: possession of a secret an admin minted.
- The only business mutation is one an admin could perform directly. It bypasses exactly one rule,
  "a new member must be an accepted friend of the acting admin", and replaces it with "a new member
  holds an admin-minted, unexpired, unrevoked, not-used-up token".
- **Passing `guard_expense_groups` (ADR 0018, migration 018).** The guard sees the caller's JWT inside a
  definer function and refuses a non-admin change to `members[]`, `member_ids` or `admin_ids`, and the friend
  rule applies to every added id. The functions need a narrow guard exception (for example a
  transaction-local flag set only inside them) that admits exactly one change: the caller appended to
  `member_ids` with one matching `members[]` entry (`role: 'member'`), nothing else on the row. Both are
  written in one statement because `members[]` must equal `member_ids` (ADR 0018's CHECK); a full group
  (`MAX_GROUP_MEMBERS`) is refused. The guard change is part of this ADR's migration and RLS tests.
- They create **no friendship** (co-members are not friends; ungrouped expenses between them still
  require one, ADR 0006), write **no** expense, settlement or event, grant **no** admin role, and
  share **no** past rows.

### 6. Refinement of ADR 0006

ADR 0006 stands: participants are registered users, found by exact confirmed e-mail, and friendship
is the gate for ungrouped expenses. What changes is only how a registered user can become a **group
member**: by an accepted friendship with an admin (unchanged) **or** by redeeming that group's
invite. Placeholder members stay out (open question 3).

### 7. Downstream facts (unchanged policies, re-verified by the RLS suite)

After a direct join the joiner passes `uid = any(member_ids)` on the group and, like every plain member
since ADR 0018, can read it but not change its name, currency, settings or member list; group expenses and events use the
membership mirror (`member_ids <@ g.member_ids`), so the joiner can at once add a group expense with
any member; `find_profiles_by_ids` already resolves co-members. Per spec D9 the joiner sees **no**
existing group expense until an admin re-shares (the D5 re-share `batchWrite`, which adds the uid to
`member_ids` only, never to `splits`). Leaving and removal stay as ADR 0013 defines them. Every
writer in `repos/invites.ts` starts with `assertOnline()` (ADR 0015).

## Alternatives considered

1. **Every click becomes a request an admin approves; no direct mode.** Safer against a forwarded
   link, but still needs a definer function (the joiner cannot insert the request), so it does not
   avoid the D10 amendment. Kept as the _approve_ mode and as the fallback if open question 1 is
   answered "approve only".
2. **Friendship on join** (redeeming creates friendships with the admin or all members). Rejected:
   friendship is a separate, consented relationship (ADR 0006) and would silently widen who can
   create ungrouped expenses with the joiner.
3. **Placeholder members** who never sign up. Rejected for now: their ids are not `auth.users` ids,
   every friendship-mirror `with check` would reject them, and claiming one later means rewriting
   `member_ids` and `splits` across rows from a definer function. A separate decision.
4. **A public `/join` read policy** on `expense_groups` (or on `group_invites`). Rejected
   (spec F2a): it would make group data readable by authenticated users who are not members,
   against spec D10's member-only visibility; the definer preview returns only name, inviter,
   member count and expiry.
5. **Storing the token in clear.** Rejected: a leaked row or backup would be a working link.

## Consequences

**Positive** — one link replaces up to 15 friendships; admins control expiry, use cap, mode and
revocation; the token never reaches a server log or the database; the joiner gains exactly what any
member has and nothing more.

**Negative** — JustSplit gains its first definer functions that mutate a business row, so D10's
"nothing that mutates business rows" now has a named exception that must stay narrow; a bug in
`redeem_group_invite` grants membership (mitigated by a lock, one update, and a suite over every
branch with `scripts/rls-mutation-check.mjs` mutations of the function body); a sign-up confirmed on
another device loses the token (the copy says so, and `next=/join/?invite=<id>` lets the page ask the
person to reopen their link); `/join/` must be added to the Supabase auth redirect allowlist (owner
action).

**Neutral** — co-members who are not friends can share group expenses but not ungrouped ones; the
welcome callout explains it and offers a normal friend request.

## Stakeholder Analysis

| Stakeholder                            | Impact                                                                                                                                                        | Mitigation                                                                                                                                                            |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Group admin                            | Can mint, share and revoke links; sees who joined and via whom (`invitedBy`). A link they post publicly can be used by anyone until it expires or is used up. | Expiry (≤ 30 days), use cap (≤ 50), at most 20 active links, revoke at any time, _approve_ mode.                                                                      |
| Invitee                                | Sees a preview (name, inviter, member count, expiry) before joining; joining makes their name and photo visible to every member.                              | The preview says so before the button; "Not now" is as prominent as "Join"; no member list before joining (no social pressure); they can leave afterwards (ADR 0013). |
| Existing members                       | A new co-member appears and can add group expenses with them; they are not made friends with the joiner.                                                      | Joining is visible in Members; past expenses are shared only by an admin's explicit re-share; no balance changes on join.                                             |
| A stranger holding a forwarded link    | Can join a group whose expenses (rent, utilities) they were never meant to see.                                                                               | _Approve_ mode (proposed default for couple/household), use cap, expiry, revocation; a joiner sees nothing written before joining until re-shared.                    |
| Someone guessing tokens                | Could try to brute-force a link.                                                                                                                              | 128-bit token, hash-only storage, per-caller rate limit of 30 per hour, `invalid` for both unknown id and wrong token.                                                |
| A person in a controlling relationship | Could be added to, or pressured into, a shared household group.                                                                                               | Joining is the invitee's own act; they can leave (ADR 0013); approve mode protects the household from outsiders.                                                      |
| Future contributors                    | A definer function that mutates `expense_groups` is a tempting precedent.                                                                                     | Section 5 states the narrow grounds; any further function needs its own D10 amendment ADR and RLS suite.                                                              |

## Supersedes

None. **Amends** spec D10 ("Server-side code is limited to …") by adding `preview_group_invite`,
`redeem_group_invite` and `decide_join_request`. **Refines** [ADR 0006](./0006-registered-participants.md)
(a registered user may become a group member by redeeming an invite, without a friendship).

## References

- Spec F2: [`../superpowers/specs/2026-11-29-f2-invite-by-link-design.md`](../superpowers/specs/2026-11-29-f2-invite-by-link-design.md)
  (§4 data model and RLS, §8 risks, §11 decisions). The spec and the roadmap land on `inceptor`
  with PR #58; until it merges, these links resolve only on branch `docs/feature-specs-2026-12`.
- Roadmap: `docs/planning/2026-12-feature-roadmap.md` §4 (ADR numbers), §6 item 1
- Spec D9, D10: `docs/superpowers/specs/2026-09-18-inceptor-migration-design.md`
- [ADR 0006](./0006-registered-participants.md), [ADR 0013](./0013-membership-lifecycle.md) (§E rate
  limit, lifecycle), [ADR 0015](./0015-writes-require-a-connection.md) (§5 roles from `admin_ids`;
  offline writes)
- Issue #65
