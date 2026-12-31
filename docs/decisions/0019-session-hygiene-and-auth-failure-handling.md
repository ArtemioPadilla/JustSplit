# 0019 — Session hygiene: the cache belongs to one user, and a dead session sends you back to sign in

## Status

`Accepted` — `risk:high`. No database change. Builds on [ADR 0004](./0004-tanstack-query-over-storage-adapter.md)
(the persisted Query cache) and [ADR 0008](./0008-toast-topology-and-cache-reset.md) (local cache reset) (a cached copy must not outlive
its person). Plan B21b (audit package).

Date: 2026-11-29

## Context

An audit of the signed-in lifecycle found five ways a person's data or trust could leak or erode on a shared
device, plus two failure paths that told them the wrong thing:

1. **Sign-out while offline skipped the cache wipe.** `signOut()` awaited the network call first; offline it
   threw and `clearPersistedQueryCache()` never ran, so the previous user's groups, expenses and settlements
   (about 500 KB) stayed in IndexedDB.
2. **The persisted cache was one shared key, wiped only by `signOut()`.** A session that ends any other way
   (expired or revoked refresh token, cleared storage) left the data on the device under the next user.
3. **The auth library's own logs** (`cybereco-auth-logs`, `-metrics`) hold the user id, email and display name in
   localStorage and survived both sign-out and "Reset local data".
4. **Expired or revoked sessions looked like generic failures.** "Sign out everywhere" makes this an ordinary
   state. Every screen showed "Could not save" or "Something went wrong" with a Retry that could never work,
   while the header still showed the person as signed in.
5. **A deep link lost its destination** (signed-out visitors went to `/landing/` with no `?next=`), and
   **every sign-in failure said "Incorrect email or password."**, including a 500, a rate limit and offline.
6. **Every protected page waited one extra round trip**: readiness was tied to the profile read although gating
   needs only the session.

## Decision

- The persisted cache is stored **per user id** (`justsplit:query:<uid>`). On sign-in every other copy is purged;
  when a session that existed ends, all copies are wiped. `signOut()` and "Reset local data" wipe all of them.
- `signOut()` wipes the cache and the auth logs **whether or not** the network call succeeds. If it fails, the
  local tokens are removed so this browser is signed out; the server-side session simply expires on its own.
  We say nothing in the UI about that: the person's goal (this device is signed out) is met.
- One module, `src/lib/session-expiry.ts`, recognises an expired or revoked session from any query, mutation or
  live subscription. It signs the device out, leaves a one-time notice, and redirects to
  `/auth/signin/?next=<current page>`. It runs once however many requests fail together and never on `/auth/`.
- `AuthGate` redirects a signed-out visitor on a deep link to sign-in carrying `?next=` (validated by `safeNext`);
  the bare root still goes to `/landing/`.
- Sign-in and sign-up classify the failure: only wrong credentials say "Incorrect email or password."
  (never which of the two); rate limits, server faults, offline and a 20 s timeout each have their own sentence.
- `$authReady` is true once the session is known; the profile arrives later. All `$profile` readers already
  tolerate null. Authorization is unchanged: RLS decides, `toGuardUser()` still grants roles from the session only.

## Stakeholder analysis

| Stakeholder                                     | Effect                                                                                                                                                                                                                                                             |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Person on a shared or borrowed device           | Gains: no previous user's money data or email survives sign-out, offline or not, and a session lost silently no longer leaves a readable copy. Residual: the server session of an offline sign-out stays valid until it expires or they use "Sign out everywhere". |
| Person whose session expired mid-task           | Gains: one clear notice and a return to the page they were on. Loses: an unsaved form draft is not restored (known limit, see Consequences).                                                                                                                       |
| Person with a correct password during an outage | Gains: is told the truth and does not start a password reset.                                                                                                                                                                                                      |
| Person who mistyped                             | Unchanged: the same single sentence, no account enumeration.                                                                                                                                                                                                       |
| Friend following a shared link                  | Gains: lands on the shared page after signing in.                                                                                                                                                                                                                  |
| Attacker with a stolen device                   | Gains nothing new: the cache is removed on sign-out and purged for other users on sign-in; tokens are unchanged. Not a defence against someone with the unlocked session itself.                                                                                   |
| Maintainers                                     | One expiry module and one error classifier instead of per-screen handling; the wipe lives in the tiny `query-cache-key` module so it never depends on a lazy chunk.                                                                                                |

## Consequences

- The cache no longer carries over between two users on one device even in the best case, at the cost of a
  cold first load for the second user. That is the point.
- `Reset local data` also removes `cybereco-auth-*` keys.
- **Not done here:** preserving an unsaved expense draft across the expiry redirect. It needs a draft contract
  in the form layer and is left as a follow-up.
- Error detection reads fields and messages (`status`, `code`, `JWT expired`, refresh token errors) because the
  storage adapter wraps PostgREST errors into plain `Error`s. If that wrapping changes to keep the original error,
  the check gets simpler, not different.
