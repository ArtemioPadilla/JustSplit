# 0032 — Invite-only beta: the sign-up gate is a database hook

## Status

`Accepted`. The owner decided on 2026-12-08: "Invite only por ahora todo, friends and family primero."
`risk:high` (plan issue F10a, Track F: it changes who can create an account and adds a business-row-creating
`SECURITY DEFINER` function, centinela §5.1). Design: `docs/superpowers/specs/2026-12-08-f10-invite-only-beta-design.md`
(§4 and §6 are this ADR's scope; the UI is F10b). Builds on [ADR 0002](./0002-canonical-schema-and-rls.md) (RLS is the
only authorization), [ADR 0006](./0006-registered-participants.md) (friends by exact e-mail),
[ADR 0013](./0013-membership-lifecycle.md) (the closed-table and rate-limit pattern) and
[ADR 0015](./0015-writes-require-a-connection.md) (writes need a connection; the F10b controls follow it).

Date: 2026-12-08

## Context

JustSplit is about to be public at `split.cybere.co`. The owner wants a closed beta: friends and family first, and
growth only through people already in. The Supabase sign-up endpoint is public (anon key), so a UI-only gate is
decoration: anyone can call `POST /auth/v1/signup` directly. And the app has no server (spec D10: no Edge Functions,
no scheduled jobs), so the gate has to live where the rest of the authorization already lives: Postgres.

An invitation should also make you friends with whoever invited you, which removes the "find each other by exact
e-mail and accept a request" step of ADR 0006 for the people most likely to split costs.

## Decision

### 1. The gate is GoTrue's Before User Created hook

`public.hook_before_user_created(event jsonb) returns jsonb`, enabled in `supabase/config.toml`
(`[auth.hook.before_user_created]`, `uri = "pg-functions://postgres/public/hook_before_user_created"`) and, in
production, in the dashboard (Authentication → Hooks) as launch gate **L5** of `docs/runbooks/cutover.md`.

It allows the sign-up (returns `{}`) when **either** the lower-cased address is in `signup_allowlist`, **or**
`user_metadata.invite_code` normalises and hashes to an `app_invites` row that is not revoked, not expired, not locked
to a different address and has uses left. In that case, in the same transaction, it locks the row `for update`, bumps
`uses` and inserts `(invite_id, lower(email))` into `app_invite_redemptions`. Otherwise it returns
`{"error": {"http_code": 403, "message": "invite_required"}}`.

- **Codes** are 80 random bits, shown as `XXXX-XXXX-XXXX-XXXX` in Crockford base32 (no I, L, O, U). Normalisation
  (upper case, spaces and dashes removed, `O`→`0`, `I`/`L`→`1`) and the hash (`sha256` of the normalised text, hex)
  are one SQL function pair (`normalize_invite_code`, `invite_code_hash`); the client must compute the same hash
  (F10b, `src/domain/inviteCode.ts`). Only the hash is stored: the code and the link are never in the database, so a
  lost link means turning that invitation off and creating another.
- **The same address retrying** (a repeated sign-up request) does not spend a second use: a redemption row for
  `(invite, address)` makes the call idempotent.
- **Concurrency**: `select … for update` serialises two sign-ups on the same code; with a 1-use code exactly one wins
  (tested with four parallel sign-ups through GoTrue).
- **Security definer, not table grants.** GoTrue runs the hook as `supabase_auth_admin`. Instead of granting that role
  `select`/`update` on the invitation tables, the function is `SECURITY DEFINER` (owner `postgres`, `search_path =
public, pg_temp`) and `supabase_auth_admin` gets `EXECUTE` on this one function plus `USAGE` on `public`, nothing
  else. A bug or injection in the auth service therefore cannot read the allowlist or the redemptions, and
  `EXECUTE` is revoked from `public`, `anon`, `authenticated` and `service_role` (Supabase's default privileges would
  otherwise hand it to the API roles). The coverage guard and `rls-mutation-check` pin both.

### 2. Observed hook contract (Supabase CLI 2.118.0, local GoTrue)

Observed by logging the event into a scratch table (removed) and driving the endpoints, not taken from the docs:

- **Event shape.** `{"user": {"id", "aud": "authenticated", "role": "", "email", "phone": "", "created_at":
"0001-01-01T00:00:00Z", "identities": [], "updated_at": "0001-01-01T00:00:00Z", "app_metadata": {"provider": "email",
"providers": ["email"]}, "is_anonymous": false, "user_metadata": {…}}, "metadata": {"name": "before-user-created",
"time", "uuid", "ip_address"}}`. The e-mail is at `user.email`; the `data` object of `signUp` (`options.data`) is
  at **`user.user_metadata`** (so `user.user_metadata.invite_code`). The user id in the event is a placeholder: the
  row does not exist yet, which is why the friendship cannot be created here (decision 3).
- **Which paths run the hook.** `POST /auth/v1/signup` (password sign-up), `signInWithOtp` for an address with no
  account, and the admin `inviteUserByEmail` all run it and are rejected without an invitation. **`auth.admin.createUser`
  (service role) does NOT run the hook**: an address the hook would reject was created fine. So the RLS helpers, the
  contract tests and the live-smoke seeding keep creating users as before and need no allowlisting; the one flow that
  signs up through the real form (B21q) does: since F10b the smoke follows a real invitation link made through `/invites`,
  with no allowlist). The spec's expectation that admin creates are gated was wrong; the tests pin the observed fact.
- **Rejection, as the client sees it.** HTTP **403**, body `{"code":403,"error_code":"unknown","msg":"invite_required"}`.
  supabase-js returns `error = AuthApiError { message: "invite_required", status: 403, code: "unknown" }` and
  `data = { user: null, session: null }`; no `auth.users` row is created. F10b maps `error.message === "invite_required"`
  (and `status === 403`) to the invite-only copy; the `code` is the unhelpful `"unknown"`, so the message is the key.
- A hook that raises (a bug) surfaces as a 500 to the client and blocks everyone; the function has no `exception`
  swallowing on purpose, and the runbook says how to switch the hook off.

### 3. `claim_app_invite()`: the accepted friendship with the inviter (spec D10 amendment)

The hook runs before the user row exists, so the island calls `claim_app_invite()` after the first session
(idempotent). It is `SECURITY DEFINER`, executable by `authenticated` and `service_role` only, and:

- takes identity from `auth.uid()` and the **confirmed** `auth.users.email` (`email_confirmed_at is not null`), never
  from the user-writable `profiles.email` (the same rule as `find_profile_by_email`); an unconfirmed address or a user
  with no redemption gets `null` and nothing changes;
- sets `app_invite_redemptions.user_id = auth.uid()` for that address, and for each such invitation with a
  `created_by` inserts `friendships(users = {inviter, caller}, status = 'accepted', requested_by = inviter)`,
  `on conflict do nothing` against `friendships_pair_uniq` (an existing row for the pair, in any status, wins);
- returns `{"inviter_id": uuid | null, "inviter_name": text | null, "friended": boolean}`: `friended` is true only
  on the call that created the friendship, the inviter fields stay the same on later calls (so the first-join card can
  still render), `inviter_name` falls back to "A JustSplit member" when the inviter has no name, and an owner
  invitation returns `inviter_id: null, inviter_name: null, friended: false`.

**This amends spec D10.** A definer function now creates a business row (an accepted friendship) without the usual
request-then-accept. Why that is still consent: the inviter created the invitation (their request) and the invitee used
it to join (their acceptance), and the sign-up page says "You'll be connected with Ana when you join" before any
password is typed. Nothing else is created: no group, no expense, no admin role. It cannot be pointed at a stranger
(the inviter is the invitation's creator, not a parameter) and the invitee can remove the friend afterwards (B13).

### 4. `preview_app_invite(p_code)`: callable by anon

The sign-up page must show "Ana invited you" to a visitor with no account, so preview is **anon-callable** (a second
spec D10 amendment; the coverage guard's "no function executable by anon" now has exactly one exception). It returns
`{"status": "ok"|"expired"|"used_up"|"revoked", "inviter_name", "locked", "masked_email", "expires_at"}`, or the bare
`{"status": "invalid"}` for an unknown **and** a wrong code (indistinguishable, so it never says whether a code
exists). Locked addresses are shown masked (`r***@gmail.com`). Guessing an 80-bit code is hopeless; on top of that
failed previews are recorded in `invite_preview_attempts(hash_prefix, at)` and past **60 failures in a rolling minute
overall** every call returns `invalid` until the window slides (a limited call is not recorded, so hammering does not
extend the block; recording prunes rows older than an hour; one advisory lock serialises the counter). The limit is
global, not per caller, because the caller is anonymous; the price is that a flood of bad guesses briefly blocks real
previews, which fail closed to "isn't valid" and recover in a minute.

### 5. Tables, quota and the owner

- `app_invites`: own-row `select`/`insert`/`update` for `authenticated` (`created_by = auth.uid()`); insert is pinned
  to `uses = 0`, `revoked_at is null`, `max_uses = 1`, `expires_at <= now() + 30 days`; no delete grant; none for anon.
  `guard_app_invites` lets the creator change only `label` and `revoked_at` (null→now, stamped by the server). It does
  not bind the service role, so the owner can extend an expiry by SQL.
- `app_invite_redemptions`, `signup_allowlist`, `invite_quotas`, `invite_preview_attempts`: RLS on, **no policy**, all
  grants revoked from `anon`/`authenticated` (ADR 0013's closed-table pattern). None is a SchemaMap collection and
  none is readable by any client; the redemptions hold unconfirmed people's e-mail addresses.
- `app_invites` is **not** a SchemaMap collection either (no `extra` column, no `updated_at`, own-row only, a hash not
  a document). `src/tests/migration-columns.ts` lists it with the server-only tables so the map-vs-migrations test
  stays exact; F10b reaches it through `repos/invites.ts`, as `profiles` has its own store. `batch_write` needs no arm.
- **Quota**: the `app_invites_quota` trigger (definer, because `invite_quotas` is closed) counts a creator's live
  invitations (used, or unrevoked and unexpired) against `coalesce(invite_quotas.quota, 5)` and raises
  `invite_quota_exceeded` (SQLSTATE `P0403`) on the one past it; a per-creator advisory lock stops two parallel inserts
  slipping through.
- **Owner**: `issue_owner_invite(label, locked_email)` (`service_role` only) inserts an unattached invitation
  (`created_by` null, outside every quota) and returns the code once. Allowlisting an address and raising a quota are
  plain SQL in the runbook (L5).

### Alternatives rejected

- **A UI-only gate** (hide the sign-up form). The endpoint is public and takes the anon key every page ships; a
  `curl` creates an account. Decoration, not a gate.
- **`enable_signup = false` plus admin-sent invitations.** Closing sign-up and creating users with the admin API
  needs a trusted caller with the service key, i.e. a server, which this app does not have (spec D10); the owner
  would have to run it by hand for every friend. It also removes member-to-member invitations.
- **Magic-link invitations** (`inviteUserByEmail`). They need the inviter to type the invitee's e-mail, bind the
  invitation to one mailbox (a forwarded link or a second address breaks it), put the delivery on the SMTP budget (L1,
  L3) and run through the same hook anyway. A code that can be shared in any messenger is what friends and family use.
- **A waiting list.** It needs a table of strangers' e-mail addresses, a privacy note and someone answering it;
  none exists. The no-invitation page says plainly to ask a friend (spec §3.2). Left open (spec §9).
- **Document mode for the tables.** `public.documents` is owner-only RLS (spec D10); relational tables with their own
  policies, as for every other collection.
- **Granting `supabase_auth_admin` table access instead of `SECURITY DEFINER`.** A wider grant to a role the auth
  service controls for no benefit.

## Consequences

**Positive** — the gate is enforced by the database for every public path, so it holds for a `curl` as for the form;
members grow the beta through trust and arrive already friends; the owner admits family by e-mail and tunes quotas
with SQL and no deploy; ending the beta is one dashboard switch and no code change.

**Negative** — a consumed code is not returned if the sign-up fails after the hook (a later failure leaves the use
spent: the inviter makes another). The hook is a single point of
failure for sign-up: a mistake in the function blocks everyone (mitigated by the RLS suite driving real sign-ups and
by L5's "allowlist yourself first, then enable, then test in a private window"). Admin-API creates bypass the hook, so
the service key remains a way in (it is anyway all-powerful). The preview limit is global: a bad-guess flood briefly
blocks real previews.

**Neutral** — the local stack, CI (`supabase start`) and the live smoke now run with the hook on; the smoke allowlists
its own sign-up address until F10b drives the real invitation link. Production keeps the hook off until L5.

## Stakeholder Analysis

| Stakeholder                                                  | Impact                                                                                                                                                                     | Mitigation                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The invitee (joins with a link)                              | Signs up in one step and lands already friends with the inviter; their e-mail is held in `app_invite_redemptions` before they confirm it.                                  | The page says "You'll be connected with Ana when you join" before any password; the friend can be removed (B13); the redemption table is unreadable by every client; the friendship is created only for the confirmed address; a locked invitation shows only a masked address.                                                                                                                                      |
| The inviter (a member)                                       | Spends one of 5 invitations per person; sees who joined (name, once friends); a leaked link lets a stranger become their friend.                                           | Single use, 14-day expiry, a visible "4 of 5 left", **Turn off** (an unused turned-off invitation returns to the count); a stranger who joined by a leaked link is only a friend, in no group, and can be removed; the inviter never sees an unconfirmed person's e-mail.                                                                                                                                            |
| A person with no invitation                                  | Cannot create an account yet; may feel excluded.                                                                                                                           | The gate is stated before anyone types a password, with one plain sentence on what to do (ask a friend); no fake waiting list, no queue position, no collected e-mail; the beta is scoped and ending it is one switch.                                                                                                                                                                                               |
| The owner                                                    | Holds the keys: allowlist, quotas, owner invitations, the hook switch; can lock themselves out; every sign-up depends on one database function.                            | Runbook L5: the hook stays off in production until the owner's address is allowlisted, then a private-window test, then a documented way to switch it off; the RLS suite drives real sign-ups through GoTrue and the mutation check kills each clause of the hook; admin creates bypass the hook so the owner can always create an account from a shell.                                                             |
| An attacker holding only the anon key (public in every page) | Can call `signUp`, `signInWithOtp` and `preview_app_invite`; wants an account without an invitation, to guess or farm codes, or to enumerate valid invitations or e-mails. | The hook rejects every sign-up path without an allowlisted address or a valid unspent code (`invite_required`, 403); 80-bit hashed codes and a global failure limit make guessing and enumeration hopeless, and unknown and wrong codes are indistinguishable; the owner tables are closed to the API roles; `claim` trusts only the session and the confirmed e-mail; the hook is executable by the auth role only. |

## Supersedes

None. It supersedes, for the beta, the open sign-up of B4 and B21q (switching the hook off restores it). It amends the
spec D10 rule that no function creates a friendship (decision 3) and that no function is executable by anon (decision 4).

## References

- Spec: `docs/superpowers/specs/2026-12-08-f10-invite-only-beta-design.md`; plan issues F10a and F10b (#93).
- Migration: `db/migrations/20260928000019_invite_only_beta.sql`; tests: `src/tests/rls/invite-*.test.ts`,
  `src/tests/rls/invites.test.ts`; mutation check: `scripts/rls-mutation-check.mjs`.
- Runbook: `docs/runbooks/cutover.md`, launch gate L5.
- Supabase Auth Hooks, Before User Created: <https://supabase.com/docs/guides/auth/auth-hooks/before-user-created-hook>

## F10b notes (what the UI does within these decisions)

- **The code travels in the URL fragment** (`/auth/signup/#invite=CODE`), which no server sees. The page keeps it in
  `sessionStorage` for the tab, removes it from the address bar with `history.replaceState` and drops it once the
  account exists. It is sent only as `options.data.invite_code`; the hook is what enforces it. Sign-out clears it.
- **The inviter sees who joined through `my_invites()`** (migration `20260928000020_invite_owner_views.sql`, a
  definer function, authenticated only). Redemptions stay closed to every client; the function returns the caller's own
  `app_invites` rows plus `joined`, a list of `{user_id, name}`. A redeemer is included only when the redemption has
  `user_id` set (they claimed, so their e-mail is confirmed) AND they are the caller's accepted friend right now. Before
  that the row is "Used · waiting for them to confirm their email", and a friend who was removed later is no longer
  named (the row reads "Used" again). The redemption e-mail is never returned.
- **A locked invitation exposes only `r***@gmail.com`** (the preview). The form therefore cannot pre-fill the address;
  it asks for it, checks the first letter and domain before the round trip, and the hook compares the full address.
- **The quota shown is the server's**: `my_invite_quota()` returns `{quota, live, left}` (`left` never below 0).
  The quota trigger and this function share two helpers (`invite_live_count`, `invite_quota_of`), so what is enforced
  and what is shown cannot drift, and an owner override is reflected. `invite_quota_exceeded` is still mapped to one
  plain sentence as the backstop for a race.
- **The first-join card** is a per-user, per-device note (`localStorage`, ADR 0019), written when `claim_app_invite()`
  answers and removed by `clearAuthLogTraces()` at sign-out. The claim runs on `/auth/callback/` and once on the
  dashboard; a local flag keeps it to one call per user per device, and the server's idempotence makes a lost flag
  harmless.
