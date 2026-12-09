# F10 — Invite-only beta (friends & family first) — Design spec

**Status:** accepted by the owner (2026-12-08: "Invite only por ahora todo, friends and family primero. Piensa en el mejor UX/UI") · **Owner:** @ArtemioPadilla · **Track:** F (issue ids `F10a`, `F10b`) · **ADR:** 0032 (`risk:high`) · **Supersedes for now:** the open sign-up of B4/B21q; F2 (group invite links, ADR 0023) stays proposed and later reuses this invitation model

## 1. Problem

JustSplit is about to go public at `split.cybere.co` (cutover B20, launch gates L0–L4). The owner wants a **closed beta**: only people invited by someone already in, starting with friends and family. Today `enable_signup = true` and anyone can create an account. A UI-only gate would be decoration: the Supabase sign-up endpoint is public (anon key), so **the gate must be enforced by the database**, like everything else in this app (RLS is the only authorization).

Two constraints shape the design:
- no server code except Postgres (spec D10: no Edge Functions, no scheduled jobs);
- a beta grows through trust. An invitation should also make you **friends with whoever invited you**. That removes the "find each other by exact e-mail and accept a request" step (ADR 0006) for exactly the people most likely to split costs.

## 2. User stories

1. As a **new person** with a link from my sister, I open it, see "Ana invited you to JustSplit", sign up in under a minute, and land already connected to Ana.
2. As a **person without an invitation**, I understand right away that JustSplit is invite-only and what to do: ask a friend who uses it. No dead end, no fake waiting list.
3. As a **member**, I can invite a few people (5 to start), see who joined, and revoke an unused invitation.
4. As the **owner**, I can let in specific people by e-mail (family) and give trusted people more invitations, from the Supabase dashboard, with no deploy.
5. As **anyone**, I can't sign up by calling the API directly, guess a code, or reuse a spent one.

## 3. UX

### 3.1 Invitation link → sign-up (the main path)

```
split.cybere.co/auth/signup/#invite=K7QM-2XRA-9FJD-TW4P
   │  the island reads the fragment (never sent to a server), keeps the code in sessionStorage,
   │  removes it from the URL, and calls preview_app_invite(code)
   ▼
┌─────────────────────────────────────────────┐
│  (A)  Ana invited you to JustSplit           │   ← inviter's display name, avatar initial
│  Split costs with friends and family.        │
│  You'll be connected with Ana when you join. │
│  ── Create your account ──                   │
│  Name  [            ]                        │
│  Email [            ]   (locked + prefilled  │
│                          when the invite is  │
│                          for one address)    │
│  Password [         ]                        │
│  [ Create account ]                          │
│  Invitation K7QM-…-TW4P ✓   valid until 22 Dec│
└─────────────────────────────────────────────┘
```

- The invitation is shown as **accepted context**, not a form field to fill. The code is printed small, with a ✓.
- With an invalid, expired, revoked or used-up code, the card says so in one plain sentence ("This invitation has already been used. Ask Ana for a new one.") and the form turns into the no-invite state below. **The page never says whether a code exists** to someone who has no valid one: "isn't valid" covers unknown codes and wrong ones alike.
- After **Create account**, the existing B21q "Check your email" notice appears (confirmation stays on).

### 3.2 No invitation (someone opens `/auth/signup/` directly)

```
JustSplit is invite-only for now
We're opening it to friends and family first.
If someone you know uses JustSplit, ask them for an invitation link.

Have a code?  [ ____-____-____-____ ]  [Continue]
Already have an account? Sign in
```

- Code input: 16 characters in groups of four. Paste-friendly: spaces, dashes and lower case are normalised. Look-alike characters can't be confused because the alphabet is Crockford base32 (no I, L, O, U); typed `O`/`I`/`L` map to `0`/`1`/`1`.
- There is **no waiting-list form**. Collecting e-mails needs a place to store them and a promise to answer, and neither exists. Owner decision later (§9).
- The landing page and the header's "Sign up" link say "Join with an invitation", so the gate is never a surprise after typing a password.

### 3.3 Inviting people (`/invites`, linked from the user menu and the Friends page)

```
Invite friends & family                      4 of 5 invitations left
┌───────────────────────────────────────────────────────────┐
│ Who is it for? (optional)  [ Mamá               ]          │
│ Only for this email (optional) [                ]          │
│ [ Create invitation ]                                      │
└───────────────────────────────────────────────────────────┘
→ after creating (shown once):  link  [Share…] [Copy link] [Copy code]
   "Anyone with this link can join until 22 Dec. It works once."

Your invitations
• Mamá        Joined · you're now friends with Rosa Padilla      3 Dec   (links to her page)
• (no label)  Waiting · expires 22 Dec                 [Turn off]
• Carlos      Used · waiting for them to confirm their email   (signed up, not yet confirmed)
• Tía         Expired                                           [Create a new one]
```

- **The link is shown once.** Only a hash is stored, so a lost link means turning that one off and creating another (a turned-off unused invitation returns to your count).
- **Share…** uses the OS share sheet (the F1b pattern), with **Copy link** and **Copy code** beside it. The message is prefilled: "I'm using JustSplit to split costs. Here's an invitation: <link>".
- Default: **1 use, expires in 14 days**. Friends-and-family invitations are personal, so there are no multi-use links in this phase.
- The count is the server's (`my_invite_quota()`), so an owner override shows: "4 of 5 left". An invitation that was used, or is waiting and unexpired, counts against it. A turned-off or expired unused one doesn't.

### 3.4 First sign-in after joining

- The friendship with the inviter is created **at sign-up** (the database does it, §4.3). On the first dashboard visit a one-time, dismissible card says: "You're connected with Ana. Create a group to start splitting." It has buttons **[Create a group with Ana]** and **[Add an expense]**. Its state is kept per user on the device (ADR 0019).
- The inviter sees the change on `/invites` ("Joined · you're now friends with …") and in Friends. There is no push and no e-mail.

### 3.5 Accessibility

- The invite card is a `region` labelled "Invitation". Its validity is plain text, never colour alone, and preview results are announced once politely.
- The code field has `autocomplete="one-time-code"`, `inputmode="text"` and `autocapitalize="characters"`, and its format is described with `aria-describedby`.
- On `/invites`, each invitation is a list row whose status is a sentence. "Turn off" buttons name the invitation ("Turn off the invitation for Mamá"). The once-only link is in a labelled region with Copy buttons that announce "Copied" once (F1b pattern).
- The 375px layout stacks everything with 44px targets. axe, the invariants and the overflow check cover `/auth/signup/` (both states) and `/invites`.

## 4. Data model and enforcement (`risk:high`)

### 4.1 Tables (migration `…_invite_only_beta.sql`)

```sql
create table public.app_invites (
  id           text primary key,                       -- generateId(); not secret
  code_hash    text not null unique,                   -- encode(sha256(upper normalised code)), hex
  created_by   uuid references auth.users (id) on delete cascade,  -- null = issued by the owner
  label        text check (char_length(label) <= 60),  -- "Mamá"; seen only by its creator
  locked_email text check (locked_email is null or locked_email = lower(locked_email)),
  expires_at   timestamptz not null default now() + interval '14 days',
  max_uses     integer not null default 1 check (max_uses between 1 and 50),
  uses         integer not null default 0,
  revoked_at   timestamptz,
  created_at   timestamptz not null default now()
);
create table public.app_invite_redemptions (            -- no client access at all
  invite_id  text not null references public.app_invites (id) on delete cascade,
  email      text not null,
  user_id    uuid,                                     -- filled once the user row exists
  at         timestamptz not null default now(),
  primary key (invite_id, email)
);
create table public.signup_allowlist (                   -- owner-managed, no client access
  email text primary key check (email = lower(email)), note text, added_at timestamptz default now()
);
create table public.invite_quotas (                      -- owner-managed, no client access
  user_id uuid primary key references auth.users (id) on delete cascade, quota integer not null check (quota between 0 and 1000)
);
```

| Table | `authenticated` | `anon` |
|---|---|---|
| `app_invites` | select / insert / update **own rows** (`created_by = auth.uid()`). Insert: `uses = 0`, `revoked_at is null`, `max_uses = 1`, `expires_at <= now() + 30 days`. `guard_app_invites` lets the creator change only `revoked_at` (null → now) and `label`. The quota trigger counts the creator's live invitations (used, or unrevoked and unexpired) against `coalesce(invite_quotas.quota, 5)` and raises `invite_quota_exceeded` | nothing |
| `app_invite_redemptions`, `signup_allowlist`, `invite_quotas` | **nothing** (RLS on, no policy, privileges revoked) | nothing |

Not in the SchemaMap except `app_invites`, read and written through `repos/invites.ts`. The code itself is never stored, and neither is the link: the repo generates 80 random bits (16 Crockford base32 characters) with `crypto.getRandomValues` and inserts only the hash.

### 4.2 The gate: `public.hook_before_user_created(event jsonb) returns jsonb`

Configured as Supabase's **Before User Created** auth hook. Locally it's in `supabase/config.toml` `[auth.hook.before_user_created]`. In production the owner turns it on in the dashboard (Authentication → Hooks), as runbook launch gate **L5**. Grants: `execute` to `supabase_auth_admin` only, revoked from `public, anon, authenticated`; the tables it reads are granted to `supabase_auth_admin`.

The hook allows the new user (returns `{}`) when **either**:
1. `lower(email)` is in `signup_allowlist` (family and the owner, added in the dashboard SQL editor), **or**
2. `user_metadata.invite_code` (sent by the sign-up form as `options.data.invite_code`) normalises and hashes to a row with `revoked_at is null`, `now() < expires_at`, `uses < max_uses`, and `locked_email` null or equal to the e-mail. The hook then, in the same transaction, sets `uses = uses + 1` (row locked `for update`) and inserts the redemption `(invite_id, lower(email))`.

Otherwise it returns `{"error": {"http_code": 403, "message": "invite_required"}}`. The client sees an `AuthApiError` with `status 403` and `message "invite_required"`, and no `auth.users` row is created; the form maps that to the §3.2 copy. **Observed against local GoTrue (ADR 0032):**
- **Gated:** every path that creates a user from outside: `POST /auth/v1/signup`, `signInWithOtp` for a new address, `inviteUserByEmail`, and OAuth (Google is off by default; an OAuth sign-up without a code is rejected unless allowlisted).
- **Not gated:** the service-role **admin `createUser`**. Only someone holding the service key can call it (the owner, the test suites), so it is not a way around the gate.

### 4.3 Friendship with the inviter: `public.claim_app_invite()` (security definer)

The hook runs **before** the user row exists, so it can't create the friendship. Instead, the island calls `claim_app_invite()` once after the first session (on `AuthCallbackIsland` and on the first dashboard load; it's idempotent). It:
- finds the caller's redemption by their **confirmed** `auth.users.email`;
- sets `user_id = auth.uid()` on that redemption;
- if the invite has a `created_by` and no friendship row exists for the pair, inserts `friendships(users = {inviter, caller}, status = 'accepted', requested_by = inviter)`;
- returns `{ inviter_id, inviter_name, friended: bool }` for the §3.4 card.

**This is the spec D10 amendment ADR 0032 records.** A definer function creates a business row (an accepted friendship) without the usual request-then-accept. Why that is consent: the inviter created the invitation (their request), and the invitee used it to join (their acceptance). Nothing else is created: no group, no expense, no admin role. It is rate-limited implicitly, since it runs once per redemption. The `friendships_pair_uniq` index keeps it idempotent.

### 4.4 Preview: `public.preview_app_invite(p_code text)` (security definer, **callable by anon**)

Returns `status` (`ok | invalid | expired | used_up | revoked`), the inviter's display name (`profiles.name`, or "A JustSplit member" when issued by the owner or the name is empty), `locked` (bool, plus the masked e-mail `r***@gmail.com` if locked) and `expires_at`. Unknown and wrong codes both return `invalid`. 80-bit codes make guessing hopeless. On top of that, failures are rate-limited by a `invite_preview_attempts(hash_prefix, at)` table (at most 60 invalid previews per minute overall; past that every call returns `invalid` for a minute). The table has no client access.

### 4.4b What an inviter can read: `my_invites()` and `my_invite_quota()` (F10b)

Two `stable`, `security definer`, authenticated-only functions (migration `…020_invite_owner_views.sql`). `my_invites()` returns the caller's own `app_invites` rows plus `joined`: the redeemers whose redemption has `user_id` set (claimed, hence confirmed) **and** who are the caller's accepted friend now, as `{user_id, name}`; never the redemption e-mail. `my_invite_quota()` returns `{quota, live, left}` using the same helpers as the quota trigger.

### 4.5 Quota and the owner

- Default **5 invitations** per member. The owner raises someone's with `insert into invite_quotas … on conflict do update` in the SQL editor (runbook snippet).
- The owner's own first access: `insert into signup_allowlist (email) values ('…')` before signing up (runbook step). The owner can also issue unattached invitations (`created_by` null) with `select issue_owner_invite('label', 'locked@email' or null)`. That function is service-role only and returns the code once. It's for family who don't have an inviter in the app.

## 5. Offline

Creating and turning off invitations are writes: `assertOnline()` in the repo, `useCanWrite()` on the controls (ADR 0015). Preview and sign-up already need the network. The page shows the shared offline sentence and keeps a typed code. `/invites` lists from the cache offline.

## 6. Tests and gates

- **RLS suite:**
  - The hook allows with an allowlisted e-mail, allows with a valid code, and consumes the code.
  - The hook rejects: no code; wrong code; expired, revoked or used-up code; a locked e-mail that doesn't match.
  - Two concurrent sign-ups on a 1-use code: exactly one succeeds.
  - `app_invites` is own-row only. Updates are limited to `revoked_at` and `label`.
  - The quota trigger rejects a 6th live invitation. Quota rows from `invite_quotas` are honoured.
  - The redemptions, allowlist and quotas tables are unreadable by `authenticated` and `anon`.
  - `claim_app_invite` friends once and is idempotent. It does nothing for an unconfirmed e-mail or a user with no redemption.
  - `preview` statuses; unknown and wrong codes are indistinguishable.
  - `rls-mutation-check` covers the hook body.
- **Existing suites that create users** seed them with admin `createUser`, which the hook does not see (§4.2), so their helpers need no change. The live-smoke sign-up flow uses a **real invitation link** created by a seeded user, checks the preview card, signs up, confirms through Mailpit, and checks that the friendship with the inviter exists. A second flow checks that `/auth/signup/` without a code shows the invite-only state, and that a direct API `signUp` without a code is rejected with `invite_required`.
- `check:offline` / `check:dist` / `axe-smoke` know `/invites/`.

## 7. Ethics

| # | Answer |
|---|---|
| 1 Intent | A small, trusted beta. People join through someone they know, and joining connects them to that person. |
| 2 No deception | The gate is stated before anyone types a password. The quota is shown as a plain count. There is no fake waiting list, and no "you're #4,312 in line". |
| 3 Persistence | No reminders to invite people and no "invite to unlock". The invite page is opt-in from the menu. |
| 6 Surveillance | The inviter sees "joined" and the new friend's name (they're now friends, which the invitation stated). They never see an unconfirmed person's e-mail. Redemptions are not readable by any client. |
| 7 Vulnerable groups | A controlling person could invite a partner so they "auto-friend". The invitee sees "You'll be connected with Ana when you join" before signing up, and can remove the friend afterwards (existing B13 flow). E-mail-locked invitations stop forwarding when the inviter wants that. |
| 8 Unintended outcomes | *Invitations sold or posted publicly:* single use, 14-day expiry, a quota of 5, and revocation. *A stranger signs up from a leaked link:* they become friends with the inviter only, not part of any group, and the inviter can remove them. *Locking out the owner:* the allowlist, plus a runbook step that the hook stays off in production until the owner's address is allowlisted. |

## 8. Implementation (issues)

### F10a. ADR 0032 + migration: tables, hook, claim, preview, quota (`risk:high`, `tdd-tier:strict`)
- Migration, `config.toml` hook, the grants above, RLS-suite cases and mutation-check coverage, `issue_owner_invite`.
- Test helpers allowlist their users. The B2b, contract and live-smoke suites stay green against `supabase start`.
- Runbook: launch gate **L5** (hook on in production after the owner's address is allowlisted), plus the allowlist, quota and owner-invite SQL snippets.
- ADR 0032, with Stakeholder Analysis: invitee, inviter, a person without an invitation, the owner, an attacker with the anon key.

### F10b. Invite-only sign-up UI, `/invites`, first-join card (`risk:high`, `tdd-tier:strict`)
- `repos/invites.ts`: `create`, `revoke`, `list`, `preview`, `claim`. Code generation, normalisation and hashing live in `src/domain/inviteCode.ts`.
- Sign-up island: §3.1 and §3.2. Error mapping for `invite_required`. Landing and header copy. Help and FAQ entries.
- The `/invites` page (§3.3), linked from the user menu and Friends, plus the dashboard first-join card (§3.4).
- live-smoke: the invited sign-up flow, the no-code state, the rejected direct sign-up, and audit states for both sign-up states and `/invites`. `/showcase`: `InviteCard`, `InviteCodeInput`.

## 9. Owner decisions left open

1. The default quota (5) and expiry (14 days).
2. Whether to add a waiting list later. It would need a table, a privacy note and someone answering it.
3. When the beta ends: turning off the hook re-opens sign-up with no code change. ADR 0032 records the switch.
4. How F2 (group invite links) builds on this. Planned: a group invitation is an `app_invites` row with a `group_id`, so one link can both let someone into JustSplit and into a group.
