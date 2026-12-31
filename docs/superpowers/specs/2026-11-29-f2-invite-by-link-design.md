# F2 — Invite to a group by link — Design spec

**Status:** accepted with amendments (2026-12-09, §12; ADR 0023) · drafted 2026-11-29 · **Owner:** @ArtemioPadilla · **Roadmap:** `docs/planning/2026-12-feature-roadmap.md` (rank **2 of 9**) · **Track:** F (issue ids `F2a`…) · **Sketches:** `docs/design/sketches/f2-invite-by-link/` · **Requires:** a new ADR (proposed `0023`), because it amends spec D10's "nothing that creates or mutates business rows" and refines ADR 0006

> Design only; no application code changed. This is the largest and highest-risk feature in the
> roadmap, and the only one that **must** add server-side code (three `security definer` functions).
> Read §4 and §11 first.

## 1. Problem and evidence

**Getting people into a group is the hardest step in JustSplit today.** To add Dani to the Lisbon
trip's group, Ana must:

1. ask Dani to create an account (out of band);
2. find Dani by exact confirmed e-mail (`find_profile_by_email`, ADR 0006, rate-limited to 30 per hour by ADR 0013 §E);
3. send a friend request and wait for Dani to accept it, because the `expense_groups` insert policy and
   `guard_expense_groups` require every added member to be an **accepted friend of the acting
   admin** (spec D10);
4. only then add Dani to the group.

Every other person in the group repeats steps 2–3 if they want Dani in an ungrouped expense. For a
trip of six that is up to 15 friendships before the first expense.

- **Original product docs.** `functional-requirements.md` §Group Management: "invite others to join a
  group via email **or a shareable link**". The feature matrix has "Invite friends (by link or
  email)" and "Invite externals to platform/events via invite links" as **Must Have / Planned**.
- **Competitors** (roadmap §2). Tricount: invite link, one-tap join, and friends can settle without
  the app. Settle Up: group link or QR, and balances are viewable in a browser without an account.
  Splid: no accounts at all, just a share code. Splitwise: invite by e-mail/SMS, bills can be added
  before the person claims the account. **JustSplit is the only one of the five where a group
  cannot be joined from a link.**
- **Architecture fact.** A link cannot work under today's RLS alone. The joiner is, by definition,
  not yet a member and not yet a friend, so no policy lets them read the group or add themselves.
  Either a definer function checks a secret and does the join, or an admin must act after every
  click. §4 designs the first and keeps the second as the fallback.

## 2. User stories

1. As a **trip organiser**, I want to drop one link in the group chat so everyone can join the trip's
   group in under a minute, without me collecting e-mails.
2. As an **invitee without an account**, I want the link to show what I am joining (group name, who
   invited me, how many members), then let me sign up and land inside the group.
3. As an **invitee with an account**, I want one tap ("Join Lisbon trip") after a preview.
4. As a **group admin**, I want to control a link: expiry, how many people can use it, revoke it at
   any time, and see who joined through it.
5. As a **household** admin, I want an optional "approve each join" mode, so a forwarded link cannot
   add a stranger without me seeing it.
6. As a **new member**, I want to see the past expenses the group decides to share with me, not an
   empty group, and to know if I am seeing only part of it.
7. As a **cautious user**, I want to know before joining that my name and photo become visible to
   every member.

## 3. UX flow

### 3.1 Admin: create a link (group detail → Members → "Invite with a link")

1. A dialog with three settings, defaults first: **Expires** in 7 days (1, 7, 30); **Can be used**
   10 times (1, 10, 50); **Join mode**: *Join directly* (default for friends/trips) or *Ask me to
   approve* (default for couple/household kinds once Track D lands).
2. **Create link** generates the token on the device and shows the link once, with **Share…**
   (`navigator.share`), **Copy** and **Show QR code**. The QR is drawn by a small lazily-imported encoder, inside
   the dialog's chunk. Copy: "Anyone with this link can ask to join *Lisbon trip* until 6 Dec.
   You can turn it off any time."
3. The Members tab lists **Active links**: created by, expiry, "3 of 10 used", **Turn off**. The
   link text itself is never shown again, because only its hash is stored (§4.1). Lost it? Create a new one.

Link format: `https://split.cybere.co/join/#<inviteId>.<token>`. The secret sits in the **fragment**, which
browsers never send to a server. Cloudflare Pages logs, the `Referer` header and analytics never see it.
`/join/` is a static Astro page with one `client:only` island (CLAUDE.md rule 3).

### 3.2 Invitee

```
open link ─► /join/ island reads #fragment, stores it in sessionStorage, clears it from the URL
          │
          ├─ signed out ─► preview card (name · "Ana invited you" · 6 members · expires 6 Dec)
          │                [Create account to join]  [I have an account]
          │                → /auth/signup?next=/join/  (the token survives in sessionStorage
          │                  on this device; the e-mail-confirmation link returns to /join/)
          │
          └─ signed in ──► preview card + "Members will see your name and photo. You'll see the
                            expenses the group shares with you."
                            [Join Lisbon trip]  [Not now]
                                 │
                 join mode direct ─► member; land on /groups/<id> with a one-time welcome callout
                 join mode approve ─► "Request sent to Ana" ; admin sees "Dani wants to join"
                                       in Members with [Approve] [Decline]
```

Error states, all plain text with a way forward: *expired*, *turned off*, *used up* ("Ask Ana for a
new link"), *already a member* (button to open the group), *signed in as someone else* (shows the
current name, offers sign out). The function answers *invalid* for any unknown or wrong token,
without saying which part was wrong.

### 3.3 After joining: past expenses

Spec D9 means the joiner sees **no** existing group expense (each row's `member_ids` was set at
write time). The admin who approves, or any admin when a direct join happens, gets a callout:
"Dani joined. Share the group's 18 past expenses with Dani? Balances will include Dani only in
the expenses where Dani is a participant." **Share past expenses** runs the D5 re-share
`batchWrite`. It adds the uid to `member_ids` only and never to `splits`, so no balance changes. The joiner,
until then, sees the D5 hint "You're seeing only the expenses shared with you."

## 4. Data model and RLS

### 4.1 `group_invites` table (`risk:high`)

```sql
create table public.group_invites (
  id           text        primary key,               -- generateId(); not secret
  group_id     text        not null references public.expense_groups (id) on delete cascade,
  token_hash   text        not null,                  -- encode(sha256(token), 'hex'); the token never reaches the DB
  join_mode    text        not null default 'direct' check (join_mode in ('direct', 'approve')),
  expires_at   timestamptz not null check (expires_at <= created_at + interval '30 days'),
  max_uses     integer     not null default 10 check (max_uses between 1 and 50),
  uses         integer     not null default 0,
  revoked_at   timestamptz,
  created_by   text        not null,
  extra        jsonb       not null default '{}'::jsonb,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index group_invites_group_id_idx on public.group_invites (group_id);

create table public.group_join_requests (               -- only for join_mode = 'approve'
  id          text        primary key,
  group_id    text        not null references public.expense_groups (id) on delete cascade,
  invite_id   text        not null references public.group_invites (id) on delete cascade,
  user_id     text        not null,
  status      text        not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  member_ids  text[]      not null,                   -- group admins at request time ∪ {user_id}
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (group_id, user_id)
);
```

**Why a hash and a separate id.** The token is 128 random bits (`crypto.getRandomValues`). The DB
stores only `sha256`. A leaked database row or backup cannot be turned into a working link, and an
admin cannot re-display a link (hence "create a new one").

| Table | select | insert | update | delete |
|---|---|---|---|---|
| `group_invites` | `uid = any(g.admin_ids)` for its group | `created_by = uid` ∧ `uid = any(g.admin_ids)` ∧ `uses = 0` ∧ `revoked_at is null` | admins of the group; `guard_group_invites` allows only `revoked_at` null → now() (`uses` changes only inside the definer function) | none (revoke instead; rows cascade with the group) |
| `group_join_requests` | `uid = user_id` ∨ `uid = any(member_ids)` | **none for `authenticated`**: only `redeem_group_invite` inserts | none: only `decide_join_request` (definer) changes `status` | `uid = user_id` (withdraw) |

### 4.2 Three `security definer` functions (the spec D10 amendment)

Both use `stable`/`volatile` as needed, `set search_path = public, pg_temp`,
`revoke execute … from public, anon`, `grant execute … to authenticated`. Both are rate-limited per caller
with the ADR 0013 §E pattern: a `invite_attempts(uid, at)` table and an advisory lock, 30 per hour. That makes
guessing pointless even before the 128-bit space.

**`preview_group_invite(p_invite_id text, p_token text)`** returns `group_name, inviter_name,
member_count, expires_at, join_mode, status` (`ok | expired | revoked | used_up | invalid |
already_member`). It never returns member names, ids or amounts. Wrong token ⇒ `invalid`, the
same as an unknown id.

**`redeem_group_invite(p_invite_id text, p_token text)`**, in one transaction:
1. `select … for update` the invite; recheck hash, `revoked_at is null`, `now() < expires_at`,
   `uses < max_uses`; caller ≠ already a member.
2. `direct`: `update expense_groups set member_ids = member_ids || uid, members = members ||
   jsonb_build_object('userId', uid, 'displayName', <profiles.name>, 'role', 'member', 'joinedAt',
   now(), 'invitedBy', invite.created_by)`. **`admin_ids` is never touched** (ADR 0015 §5: roles come
   from `admin_ids` only). Then `uses = uses + 1`.
   `approve`: insert a `group_join_requests` row (`member_ids` = current admins ∪ {uid}); `uses + 1`.
3. Returns `{ status, group_id }`.

**`decide_join_request(p_request_id text, p_approve boolean)`**: caller must be in the group's current
`admin_ids`. On approve it does the step-2 update and sets `status`. On decline it only sets `status`.

**What this amends.** Spec D10 says server code is limited to authorization triggers, `batch_write`
and the profile functions, "nothing that creates or mutates business rows". `redeem_group_invite`
mutates `expense_groups.member_ids`. Proposed ADR 0023 records:
- **Why it is still authorization, not business logic.** It is the server-side half of a capability
  check (possession of a secret an admin minted). The only mutation it performs is the one an
  admin could perform directly. It bypasses exactly one rule, "a new member must be an accepted friend of the
  acting admin", and replaces it with "a new member holds an admin-minted, unexpired, unrevoked
  token".
- **How it passes `guard_expense_groups` (B21a, ADR 0018).** The guard runs with the caller's JWT even inside a
  definer function, and since migration 018 it refuses any non-admin change to `members[]` as well as to
  `member_ids`/`admin_ids`, and checks the friend rule for every added id. The functions therefore need a
  narrow guard exception, for example a transaction-local flag set only inside them
  (`set_config('justsplit.invite_redeem', '<group id>:<uid>', true)`) that the guard accepts for exactly one
  change: `<uid>` appended to `member_ids` and one matching `members[]` entry with
  `role: 'member'`, nothing else on the row. `members[]` must still equal `member_ids` (the B21a CHECK), so both
  are written in the same statement, and the redeem refuses a full group (`MAX_GROUP_MEMBERS` = 50 in the app;
  the database bound is 200). The guard change and its RLS tests are part of F2a.
- **What it deliberately does not do.** It creates no friendships (the joiner and members become
  co-members, not friends; ungrouped expenses between them still require a friendship, ADR 0006).
  It writes no expense, settlement or event. It grants no admin role. It shares no past rows (§3.3
  is an admin action through the existing policies).

### 4.3 Downstream RLS facts (unchanged policies, re-verified by tests)

- After a direct join, the joiner passes `uid = any(member_ids)` on the group, so the group row is readable like
  any member's. Like every plain member since B21a (ADR 0018), the joiner cannot change the group's name,
  currency, settings or member list: those are admin-only in `guard_expense_groups`.
- Expenses and events with `group_id` use the membership mirror (`member_ids <@ g.member_ids`), so
  the joiner can immediately create group expenses with any member. That is the whole point.
- `find_profiles_by_ids` already returns co-members via `expense_groups.member_ids`, so the joiner's
  name resolves for everyone with no change.
- Leaving and removal stay as ADR 0013 defines them.

### 4.4 Out of scope here, and why: placeholder members (people who never sign up)

ADR 0006 requires participants to be registered users. A placeholder ("Dani, not joined yet")
would need `member_ids`/`splits` entries that are not `auth.users` ids. Every `with check` that
calls the friendship mirror would reject them, and claiming a placeholder later means rewriting
`member_ids` and `splits` across every row that names it, from a definer function. That is a much
bigger amendment, recorded in §11.3 as a separate decision.

## 5. Offline behaviour

- Creating, turning off, joining, approving and declining are writes. They are blocked offline with
  `useCanWrite()` and refused by `assertOnline()` in `repos/invites.ts` (ADR 0015). Nothing is
  queued.
- The `/join/` page shell is precached like every page (B19). Opened offline, it shows "You're
  offline. Connect to see this invitation", and the token stays in sessionStorage so reconnecting
  continues the flow without re-opening the link.
- `check:offline` gains `/join/` (the shell loads offline, and no Supabase request is made).

## 6. Accessibility

- The preview card is a `<main>` landmark with an `h1` naming the group. The join button's
  accessible name includes the group ("Join Lisbon trip").
- Error states go into an `role="status"` region announced once, and each has a focusable next step.
- The QR code is supplementary. It has `role="img"` with `aria-label="QR code for the invite link"`, and the
  link and Copy are always present beside it.
- Expiry and use-count selects are labelled `radio-group`s. "3 of 10 used" is text, not only a bar.
- The admin's "Dani wants to join" item is a list row with labelled Approve and Decline buttons, and arrival
  is announced politely once. The B19d invariants cover it.
- 375px: the preview card is single column and the primary action is ≥ 44 px tall. 1280px: the card is centred,
  max 28rem.

## 7. Ethics review

| # | Item | Answer |
|---|---|---|
| 1 | Intent declared | Lets people who already share costs **get into the same group with less effort**. It benefits the group. Growth for JustSplit is a side effect, never a lever: no "invite N friends" prompts and no rewards. |
| 2 | No deception, no coercion | The preview states what joining shares (name and photo to all members) and what it does not (no past expenses unless shared, no friendship created). "Not now" is as prominent as "Join". Sign-up is required and said so up front, never revealed after a preview tease. |
| 3 | Asymmetric persistence | Links expire (7 days by default, 30 max) and have a use cap. Admins see and revoke them. There is no re-nagging an invitee who did not join, and JustSplit never contacts the invitee: the admin's own share sheet does. |
| 4 | Borrowed credibility | The preview shows "Ana invited you" from the group's denormalised display name. It does not show a verified badge, because names are user-chosen (copy: "Names are chosen by each person"). |
| 5 | Emotional cues | No FOMO copy ("Your friends are waiting!"). The neutral welcome callout. |
| 6 | Surveillance | `invitedBy` and "joined via link" are visible to admins, the stated purpose of story 4. No click tracking: a preview that is never redeemed is not recorded, except in the rate-limit table (uid + time, deleted with the account; the purpose is stated in ADR 0023). |
| 7 | Vulnerable groups | A forwarded link could add a stranger to a household group that exposes rent and utility amounts. Mitigated by *Ask me to approve* (the default for couple/household), the use cap and expiry, and the joiner seeing nothing past until shared. Someone added by a controlling partner can still leave (ADR 0013 lifecycle). |
| 8 | Unintended-but-predictable outcomes | *Link posted publicly*: the use cap, expiry, revoke and approve mode. *Brute force*: 128-bit token, hash-only storage, per-caller rate limit. *Social pressure to join*: the invitee sees no member list before joining, so no "your friends are here" pressure. *Admin mints a link to bypass a friend's refusal of a friend request*: joining is the invitee's own act, so this is not a bypass. |

Tier 2 for F2a/F2b (`risk:high`); tier 1 for F2c/F2d.

## 8. Risks

| Risk | Mitigation |
|---|---|
| A definer function with a bug grants membership wrongly | One function, one update, `for update` lock; a B2b-style suite on every branch (expired, revoked, used-up, wrong token, already a member, approve mode, concurrent redeem of the last use), plus `scripts/rls-mutation-check.mjs` mutations of the function body must make tests fail |
| Sign-up e-mail confirmation opens on another device and loses the token | The copy says "open the confirmation e-mail on this device, or re-open the invite link". The invite id goes in `next=/join/?invite=<id>` (not secret), so the page can say "Open your invite link again to finish joining" |
| Spec D9 empty-group surprise | The §3.3 re-share callout and the D5 hint |
| Supabase auth redirect allowlist | `/join/` added to the redirect URLs (owner action, as in B20a) |
| Abuse by mass-creating links | The insert is admin-only; at most 20 active links per group (a partial unique count via the guard trigger; tested) |
| The friendship model diverges ("we share a group but can't split outside it") | Explained in the welcome callout. A one-tap "Add Ana as a friend" sends a normal pending request (ADR 0006 flow) |

## 9. Acceptance criteria

1. An admin creates a link. The DB row holds the hash only (asserted against `supabase start`), and
   the link carries the token in the fragment.
2. A signed-out invitee sees name, inviter and member count, signs up, confirms, returns to `/join/`
   and joins. They land on the group page, and their uid is in `member_ids`, `members[]`
   (`invitedBy` set) and **not** in `admin_ids`.
3. Expired, revoked, used-up and wrong-token links show the right message. A wrong token and an
   unknown id are indistinguishable.
4. Approve mode creates a request that only that group's admins can decide. Approving adds the
   member, and declining adds nothing.
5. The joiner can immediately add a group expense that includes any member (membership mirror), and
   cannot read any group expense written before joining until an admin re-shares.
6. The 31st `preview` or `redeem` call in an hour by one caller is refused.
7. Offline, every write control is `aria-disabled` with the shared sentence, and `/join/` loads from the
   precache.
8. axe has no violations; the `test:live` walk covers create link → (second browser context) join;
   overflow and invariants pass at 375px.
9. `npm run check`, `test:rls` and `check:offline` are green. ADR 0023 is merged before F2a deploys.

## 10. Implementation plan (issues)

### F2a. ADR 0023 + migration: `group_invites`, `group_join_requests`, definer functions (`risk:high`, `tdd-tier:strict`)
- [ ] ADR `0023-group-invite-links.md`: the spec D10 amendment (§4.2), the hash-only token,
      fragment links, rate limit, what the functions never do, rejected alternatives (admin approves
      every click with no direct mode; friendship-on-join; placeholder members; a public
      `/join` read policy); Stakeholder Analysis (admin, invitee, existing members, a stranger
      holding a forwarded link)
- [ ] Migration `<next timestamp>_group_invites.sql` (dbmate, `db/migrations/`): tables, policies, `guard_group_invites`, the 20-active cap,
      `invite_attempts` + rate limit, `preview_group_invite`, `redeem_group_invite`,
      `decide_join_request`; grants and revokes; down section
- [ ] SchemaMap: `group_invites` (+ `batch_write` arm). `group_join_requests` is read through the
      adapter but never written by it (no `batch_write` arm, and a test asserts the arm is absent)
- [ ] RLS suite: every branch in §8 row 1; `rls-mutation-check` covers the function
- [ ] Acceptance: `test:rls` green; §9 items 1, 3, 4 (DB level), 6

### F2b. Repos + `/join/` page and island (`risk:high`, `tdd-tier:strict`)
- [ ] `src/lib/data/repos/invites.ts`: `create` (generates the token, hashes it with Web Crypto
      `subtle.digest`, inserts, returns the link once), `revoke`, `preview`, `redeem`,
      `decide`; each writer starts with `assertOnline()`
- [ ] `src/pages/join.astro` + `JoinIsland` (`client:only="react"`, skeleton fallback): fragment →
      sessionStorage → `history.replaceState` to strip the hash; signed-out preview; `next=` round
      trip through `AuthIsland`/`AuthCallbackIsland`; all error states
- [ ] `check:offline` and `check:dist` learn `/join/`; Supabase redirect allowlist note in
      `docs/runbooks/staging.md`
- [ ] Tests: fragment handling, sessionStorage survival across the sign-up redirect (mocked), every
      status message, offline state
- [ ] Acceptance: §9 items 2, 3, 7

### F2c. Admin UI: invite dialog, active links, join requests, QR
- [ ] `InviteLinkDialog` (`LazyDialog`): settings, create, Share/Copy, QR (lazy encoder in the
      dialog chunk; `check:budgets` green without raising a budget)
- [ ] Members tab: Active links list with Turn off; Join requests with Approve/Decline;
      `useCanWrite()` on every control
- [ ] `/showcase`: `InviteLinkDialog`, `JoinPreviewCard`
- [ ] Acceptance: §9 item 4 (UI), 8

### F2d. Past-expenses re-share callout (depends on issue D5's re-share batch, or ships it)
- [ ] Callout after a join (admin side) + D5 hint (joiner side); the batch adds the uid to
      `member_ids` only (test: `splits` untouched, balances of existing members unchanged)
- [ ] Acceptance: §9 item 5

**Order:** F2a → F2b → F2c → F2d. F2a and F2b are one release (a link that cannot be redeemed is useless).

## 11. Decisions for the owner

1. **Accept the spec D10 amendment** (a definer function that adds a member on a valid token).
   Without it the only option is "every link click becomes a join request an admin approves via
   `decide_join_request`". That is still a definer function, so the amendment is needed either way;
   the choice is only whether *direct* mode exists.
2. **Defaults**: 7-day expiry, 10 uses, direct for friends/trips and approve for couple/household.
3. **Placeholder (not-yet-registered) members**: keep ADR 0006 (recommended for now) or open a
   separate `risk:high` spec for claimable placeholders.
4. **Event invites**: v1 is groups only. A trip invites through its group (Track D trips carry `groupId`).
   An ungrouped event cannot get a link, and the dialog offers "Create a group for this trip".
5. **Read-only browser view without an account** (Settle Up does this): rejected here, because a
   bearer link to financial data is a different risk class. Confirm.

## 12. Amendment (2026-12-09): built on the invite-only beta's `app_invites`

F10 (invite-only beta, ADR 0032) shipped after this spec was written. A group link built as §4 describes
would be blocked by its sign-up gate. A newcomer holding only a group token could not create an account,
so story 2 would break. [ADR 0023](../../decisions/0023-group-invite-links.md) therefore redesigns §4–§5.
**Where they differ, the ADR wins.** In short:

| This spec (§4, §10)                                           | As built (ADR 0023)                                                                                                    |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `group_invites` table, 128-bit `#<id>.<token>` links          | `app_invites.group_id`; the existing 80-bit hashed code; link `/join/#<code>`                                         |
| `preview_group_invite`                                        | `preview_app_invite` gains `kind`, `group_name`, `member_count`                                                       |
| `redeem_group_invite`                                         | `join_group_with_invite(code)` for signed-in people; `claim_app_invite()` joins newcomers after sign-up              |
| A separate rate-limit table, 30 calls per hour                | `group_join_attempts`, 30 **failed** joins per hour per caller, plus the global preview limit of ADR 0032          |
| Approve mode, `group_join_requests`, `decide_join_request`    | Deferred to **F2e**                                                                                                     |
| At most 20 active links per group                             | Bounded by the creator's invitation quota (ADR 0032; default 5 live)                                                  |

The UX in §3, the accessibility in §6, the ethics review in §7 and the acceptance criteria in §9 still
apply, except the approve-mode items. The issues become:

- **F2a**: DB, ADR and RLS suite.
- **F2b**: `/join/` page, repos, and the sign-up hand-off.
- **F2c**: admin dialog and Active links in Members.
- **F2d**: dropped (2026-12-09, #106). §3.3 assumed that a later joiner sees no earlier group expense
  (spec D9), but ADR 0013 (migration `20260928000012`) shows a group member **every** row of the group through
  `can_see_shared_row`. A joiner already sees the whole history. Re-sharing would only keep rows after the
  person leaves the group, which does not justify a callout or a hint. §9 item 5's second half
  ("cannot read any group expense written before joining until an admin re-shares") is therefore void.
- **F2e**: approve mode.
