# 0028 — A device-local draft that is never sent automatically is not a write (addendum to ADR 0015)

## Status

`Proposed`, awaiting owner decision. Addendum to [ADR 0015](./0015-writes-require-a-connection.md)
(plan issue F7a, Track F). The spec rates F7 tier 1 because it changes no schema and no RLS, and notes
the owner may still label it `risk:high` given ADR 0015; this ADR carries a Stakeholder Analysis so
either label is covered. Nothing here is implemented.

Open questions (spec F7 §11), none resolved:

1. **Accept this addendum** (drafts are not writes). The spec recommends it.
2. **Scope**: create-expense drafts only (recommended) vs also edits (stale-base conflicts return)
   and settlements (a payment attestation as a draft is confusing; not recommended).
3. **Encrypt at rest**: recommended, with honest copy about what it protects.
4. **Sign-out default**: keep drafts across sign-out, or delete them by default.

Date: 2026-11-29

## Context

ADR 0015 made writes impossible offline and rejected a queue. Its form rule, "nothing typed is
lost", holds only while the page stays mounted: close the tab, let the browser discard it, or
navigate away, and an expense typed on a trip without signal is gone. ADR 0015 §1 allows revisiting a
queue "only as its own issue, with an explicit outbox surface (what is waiting, per-write status,
cancel), conflict resolution, and a decision on sign-out".

F7 does not build that queue. It lets a person save a **draft on this device** and later submit it
themselves through the ordinary form. The spec puts `src/lib/drafts.ts` on the exemption list of
`src/tests/offline-write-coverage.test.ts`, which requires a reason per entry, and calling a durable
store of user input "not a write" reverses nothing in ADR 0015 only if the boundary is written down.

## Decision

### 1. The addendum

**A device-local draft that is never sent automatically is not a write.** `assertOnline()` does not
apply to saving, listing, opening or deleting one. The coverage test's exemption list gains
`src/lib/drafts.ts` with that reason (the list requires a reason per entry, by design). Everything
else in ADR 0015 stands: no data-layer write starts offline, nothing is queued, `networkMode:
'always'` for mutations, every write control reads `useCanWrite()`.

### 2. What makes a draft not a queue

| ADR 0015 concern                                                   | How a draft answers it                                                                                                           |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| "The person must never believe money was recorded when it was not" | Labelled "on this device, not shared" on every surface; never in balances, real expense lists, totals or exports                 |
| "A replay is a new decision under changed facts"                   | **No replay.** The person reopens the draft in the live form, which re-validates against fresh data, and presses the normal Save |
| "Multi-step writes have no clean replay"                           | Submission is the ordinary create path (row → receipts → `images` patch), online, in the foreground                              |
| A durable queue must survive sign-out and account switching        | Drafts are scoped to the uid, with an explicit choice at sign-out                                                                |
| "A silent queue is the failure mode"                               | An explicit save, a visible list, an explicit submit; nothing automatic                                                          |

### 3. Storage (no Supabase schema change, no RLS change)

IndexedDB database `justsplit-drafts`, store `drafts`, key `[uid, draftId]`, value
`{ schemaVersion, savedAt, kind: 'expense-create', input, receipts }`, validated by the B3 Zod
write-input schema on save **and** on open (`safeParse`, partial recovery after an app update). Caps:
20 drafts, 3 receipts each (≤ 1 MiB, resized as B5b does). Listed only for the signed-in `$user.id`;
another account on the device never sees them. `resetLocalData()` (ADR 0008) deletes them and its
dialog says so. Not part of the TanStack Query cache and not in the service worker, which still never
caches Supabase traffic. If question 3 is accepted: an AES-GCM key per uid, a non-extractable
`CryptoKey` in IndexedDB; it stops drafts being readable as plain JSON from disk or backups, not
someone holding the unlocked device and browser profile, and the help copy says only "Drafts are
stored on this device only."

### 4. Validation on open is a hint; RLS decides at Save

Opening a draft re-reads the group or event and the friend list (the cache when offline, for viewing
only) and checks, as UX hints, what the RLS policies will enforce: payer and participants still
members or accepted friends, the container still exists, the currency is valid. Problems are shown
inline before Save. RLS remains the authority (CLAUDE.md rule 8). A draft is deleted only after its
write succeeds.

### 5. Sign-out

A pre-step in the UI, **not in `stores/auth.ts`**, so sign-out stays available offline and never
depends on drafts (ADR 0015 §4): with drafts present, a dialog offers _Keep them for next time_,
_Delete drafts_ or _Cancel_ (Cancel is the default focus). The default is question 4.

ADR 0019 (B21b) adds a sign-out with no UI: `session-expiry.ts` signs the device out when a token is
expired or revoked, and every sign-out wipes the per-user Query cache even offline. ADR 0019 names "an
unsaved form draft is not restored" as a known limit, which this ADR removes, so drafts survive that
automatic path, encrypted under the uid until the same person signs in. ADR 0019's principle that one
person's data does not outlive them on a shared device weighs toward _Delete_ as the default for an
explicit sign-out (question 4).

## Alternatives considered

1. **A background-sync queue or IndexedDB outbox replayed on reconnect.** Rejected for the reasons in
   ADR 0015 §1 (attestations recorded late, replays under changed facts, multi-step writes, sign-out),
   which this addendum does not reopen.
2. **Status quo** (values survive only while the page is mounted). Loses expenses typed offline when
   the tab is closed or discarded.
3. **Guard draft saving with `assertOnline()`.** Contradicts the purpose: the draft is the action
   available offline.
4. **Drafts of edits and settlements.** Not proposed for v1 (question 2): an edit draft has a stale
   base, and a settlement draft blurs the attestation.

## Consequences

**Positive** — an expense typed without signal survives a closed tab or a restart; no write is ever
sent without the person pressing Save online; no conflict engine is needed because nothing is
replayed.

**Negative** — user data now persists on the device outside the Query cache, which raises the stakes
on shared devices; browsers may evict IndexedDB (iOS Safari after 7 days without a visit), so drafts
are a convenience, not a guarantee; one more exemption in the coverage test.

**Neutral** — ADR 0015's rule for data-layer writes is unchanged; F8's `payers` (if accepted) travel
in the draft payload like any other field.

## Stakeholder Analysis

| Stakeholder                                                  | Impact                                                                   | Mitigation                                                                                                                  |
| ------------------------------------------------------------ | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| A traveller offline                                          | Can save an expense as a draft and submit it later.                      | "Save as draft on this device" is a real, enabled button offline; one back-online notice per session; nothing auto-submits. |
| The other people in the expense                              | Do not see a draft until it is submitted; balances move only when it is. | Drafts never count in balances; the submit runs the ordinary create path under current RLS.                                 |
| The next user of a shared or borrowed device                 | Could see someone's unsent spending.                                     | uid scoping, the sign-out choice, encryption at rest (question 3), local-data reset.                                        |
| A person whose draft became invalid (someone left the group) | The draft cannot be saved as it is.                                      | Problems shown before Save in an error summary; Save blocked until fixed; the draft is kept.                                |
| Screen-reader and keyboard users                             | Need to know the draft is local and why Save is blocked.                 | Accessible description "not shared until you submit it"; the ADR 0015 sentence on Save; focus moves to the error summary.   |
| Future contributors                                          | Might read the exemption as permission for a queue.                      | Section 1 limits it to drafts never sent automatically; a queue still needs ADR 0015 §1's requirements and its own issue.   |

## Supersedes

None. **Amends** [ADR 0015](./0015-writes-require-a-connection.md) by addendum: a device-local draft
that is never sent automatically is not a write, and `src/lib/drafts.ts` joins the coverage test's
exemption list with that reason. ADR 0015 §1 (no queue) stands.

## References

- Spec F7: [`../superpowers/specs/2026-11-29-f7-offline-drafts-design.md`](../superpowers/specs/2026-11-29-f7-offline-drafts-design.md)
  (§4 data model, §4.3 why this is not an ADR 0015 violation, §11). The spec and the roadmap land on
  `inceptor` with PR #58; until it merges, these links resolve only on branch
  `docs/feature-specs-2026-12`.
- Roadmap: `docs/planning/2026-12-feature-roadmap.md` §4, §6 item 4
- [ADR 0008](./0008-toast-topology-and-cache-reset.md) (local-data reset), [ADR 0015](./0015-writes-require-a-connection.md)
- `src/tests/offline-write-coverage.test.ts`, `src/lib/offline-write.ts`
- Issue #65
