# 0017 — Offline boot, persisted profiles, request timeouts and per-tab reload

## Status

`Accepted` — `risk:high` (Stakeholder Analysis below). Implements plan issue B21e. Builds on
[ADR 0015](./0015-writes-require-a-connection.md) (no offline writes) and
[ADR 0004](./0004-tanstack-query-over-storage-adapter.md) (Query over the StorageAdapter); nothing
in them changes.

Date: 2026-11-29

## Context

B21e makes the app recover instead of stalling: an offline reload shows cached data, a stale chunk
after a deploy recovers with one reload, and a hung request fails instead of leaving a skeleton
forever. Three of those changes touch `src/lib/data/` and carry user-visible or privacy weight:

1. `useProfiles` now sets `meta: { persist: true }`, so the profiles query is written to the
   device's IndexedDB cache. Those rows hold **other users'** display names and avatar URLs.
2. `src/lib/data/client.ts` wraps every Supabase request in `createTimeoutFetch`
   (`src/lib/data/fetch-timeout.ts`), aborting after 15 s.
3. `pwa-register.ts` reloads only the tab whose user accepted a service worker update.

## Decision

- **Persisted profiles.** Only the profiles query opts in. It holds exactly the fields RLS already
  lets the signed-in user read (name, avatar URL of people sharing a group or friendship); nothing
  broader is fetched to fill the cache. The existing cache reset on sign-out (ADR 0008) clears it,
  so it never outlives the session on a shared device. Rejected: not persisting, which leaves an
  offline reload showing ids instead of names.
- **15 s timeout, `/storage/v1/` exempt.** A timeout surfaces as a normal query error with Retry,
  the same path as a 500. Storage transfers (receipt and avatar uploads) are exempt because a slow
  but progressing upload is not hung, and aborting one mid-way would leave the half-applied
  multi-step writes ADR 0015 exists to prevent. Writes are still gated by `assertOnline()`; the
  timeout does not queue or retry them. A caller-supplied abort signal is still honoured.
  Rejected: a per-repo timeout (easy to miss a call site) and no exemption (breaks slow uploads).
- **Per-tab reload.** The tab that clicked Reload reloads on takeover; other tabs show a notice and
  keep their state, so a half-filled form in another tab is not discarded.

## Consequences

**Positive** — offline reload names people; hung requests end in a recoverable error; an update in
one tab never destroys work in another.

**Negative** — other users' display names and avatar URLs now sit in the device cache until
sign-out. A slow-but-working API call over 15 s fails and needs a manual retry.

**Neutral** — storage transfers keep their previous unbounded behaviour.

## Stakeholder Analysis

- **Signed-in user:** gains offline names and no infinite skeletons; bears the 15 s cutoff on very
  slow links. Benefit outweighs cost; Retry is always offered.
- **Other group members / friends (data subjects):** their name and avatar URL are copied to a
  device they do not control. Exposure is limited to data the device owner could already see,
  nothing new is requested, and sign-out clears it. Residual risk: someone with access to an
  unlocked signed-in browser profile could read the cache, which equals reading the app itself.
- **Shared-device users:** protected by the sign-out cache reset; a user who closes the tab without
  signing out is in the same position as before this change.
- **Owner/operator:** no new server load or cost; timeouts reduce hung connections.

## Supersedes

None.

## References

- Plan issue B21e; `src/lib/data/fetch-timeout.ts`, `src/lib/data/hooks/useProfiles.ts`,
  `src/lib/pwa-register.ts`
- [ADR 0008](./0008-toast-topology-and-cache-reset.md), [ADR 0015](./0015-writes-require-a-connection.md)
