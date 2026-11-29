# F7 — Expense drafts on this device (offline-friendly, never queued) — Design spec

**Status:** proposed (2026-11-29) · **Owner:** @ArtemioPadilla · **Roadmap:** `docs/planning/2026-12-feature-roadmap.md` (rank **7 of 9**) · **Track:** F (issue ids `F7a`…) · **ADR 0015 position:** **respects it**; proposes a clarifying addendum (proposed ADR 0028) that a device-local draft is not a write

> Design only; no application code changed. This is **not** an offline write queue. Nothing is
> ever sent without the person pressing Save while online.

## 1. Problem and evidence

On a trip, the moment an expense happens (a taxi, a market, a mountain hut) is often the moment
there is no signal. ADR 0015 made the honest choice: writes are disabled offline and nothing is
queued. But it leaves a gap. The form keeps its values only while the page stays open ("Nothing
typed is lost. A blocked form is still mounted"). Close the tab, lock the phone long enough for the
browser to discard it, or navigate away, and the expense is gone. People then forget it, and the
trip's balances are wrong.

- **Original product docs.** Functional requirements §Cross-Platform: "function offline with limited capabilities,
  syncing data when connectivity is restored". User story 11: "even with limited internet connectivity".
- **Competitors** (roadmap §2). Splitwise, Tricount and Settle Up all add offline and sync later. **None documents
  conflict handling.** A Tricount review (Oct 2024) reports a **week of trip data lost** after an update
  because it never reached the server. That is ADR 0015's "silent queue is the failure mode" made real. Splid is
  offline-first with no accounts.
- **ADR 0015** says to revisit a queue "only as its own issue, with an explicit outbox surface (what is
  waiting, per-write status, cancel), conflict resolution, and a decision on sign-out". Drafts meet the
  first and third requirements by construction and **avoid needing the second**, because a draft is never replayed: a person
  re-submits it through the normal form, under the current facts and the current session.

## 2. User stories

1. As a **traveller offline**, I want **Save as draft** on the expense form, so I can record the taxi
   now and submit it later.
2. As that traveller **back online**, I want a calm notice "2 drafts on this device", and to review and
   submit each one through the normal form.
3. As a **careful person**, I want to be sure nothing is sent automatically, and to see clearly that
   drafts are only on this device.
4. As someone **signing out** on a shared or borrowed device, I want to be warned about unsent drafts and to
   choose to delete them.
5. As a **group member**, I want a draft whose group or participants changed meanwhile to be flagged
   before I submit, not silently rejected.

## 3. UX flow

### 3.1 Saving a draft

- Offline, the expense form's primary button stays **Save** (`aria-disabled` plus the ADR 0015 sentence)
  and a new secondary button appears: **Save as draft on this device**. Online, the draft button is in
  the form's overflow (⋯) only, for "finish later".
- Saving a draft shows a confirmation: "Draft saved on this device. It isn't shared with anyone yet." The
  page then returns to where the person came from.
- **Receipt photos** are kept with the draft (resized as B5b does, ≤ 1 MiB each, max 3 per draft,
  max 20 drafts), in IndexedDB.

### 3.2 Finding drafts

- **Drafts** list at `/expenses/list` (a tab "Drafts (2)" shown only when drafts exist on the device) and a
  dashboard card "2 drafts on this device · Review".
- When the browser fires `online` and drafts exist, the existing `OfflineBanner` region shows, once per
  session: "You're back online. 2 expense drafts are waiting on this device. [Review]". It never
  auto-opens anything and never submits.
- Each draft row: description, amount, date, group or event, "Saved 3 h ago", **Open** and **Delete**.
- **Open** loads `/expenses/new` (or the edit form for a draft of an edit, §11.2) pre-filled. Before
  rendering it validates against **fresh** data (§4.2) and shows any problem inline. The person presses
  the normal **Save**. On success the draft is deleted. On failure the draft remains.

### 3.3 Sign-out

`signOut()` in `stores/auth.ts` gains a pre-step in the UI (not in the store, so sign-out stays
available offline and never depends on this, ADR 0015 §4): if drafts exist, a dialog says "You have 2
expense drafts on this device that haven't been shared. [Keep them for next time] [Delete drafts] [Cancel]".
**Keep** leaves them encrypted under the uid (§4.1). A different account signing in on this device never
sees them.

**Since B21b (ADR 0019)** a session can also end without this dialog: `session-expiry.ts` signs the device out
and redirects to sign-in when a token is expired or revoked, and sign-out wipes the per-user Query cache even
offline. ADR 0019 lists "an unsaved form draft is not restored" as a known limit, which is exactly what F7
fixes, so drafts must survive that automatic path (they stay encrypted under the uid until the same person
signs in again). ADR 0019's principle that one person's data does not outlive them on a shared device argues
for **Delete** as the default at an explicit sign-out; §11.4 is the owner's call.

## 4. Data model

### 4.1 Device storage only (no Supabase schema change, no RLS change)

- IndexedDB database `justsplit-drafts`, store `drafts`, key `[uid, draftId]`. The value is
  `{ schemaVersion, savedAt, kind: 'expense-create', input: ExpenseWriteInput, receipts: Blob[] }`,
  validated by the B3 Zod write-input schema on save **and** on open (`.safeParse`; a draft that fails
  after an app update opens with the parseable fields only and a notice).
- **Scoped to the uid.** Drafts are listed only for the signed-in `$user.id`. `resetLocalData()`
  (B17b's local-cache reset) deletes them, and the reset dialog's copy lists drafts among what will be
  lost.
- **Encryption at rest (owner decision §11.1)**: an AES-GCM key per uid, generated with Web Crypto and
  stored as a non-extractable `CryptoKey` in IndexedDB. It does not protect against someone with the
  unlocked device and the browser profile. It does stop drafts being readable as plain JSON from disk or
  backups. The honest framing in the help copy is: "Drafts are stored on this device only."
- Not part of the TanStack Query cache (which is wiped on sign-out, ADR 0008), and not in the service
  worker. The SW still never caches Supabase traffic (B19).

### 4.2 Validation on open (no replay, so no conflict engine)

Opening a draft re-reads, from the network, the group/event and the friend list (or uses the cache when
offline, for viewing only) and checks the same rules the RLS policies will enforce, as **UX hints**:
the payer and every participant are still members (group or event) or accepted friends (ungrouped).
The group or event still exists. The currency is valid. Problems are shown inline ("Sam is no longer
in Home. Remove Sam from the split to save"). RLS remains the authority at Save time (CLAUDE.md rule 8). The
client check only explains in advance what Postgres would reject.

### 4.3 Why this is not an ADR 0015 violation

| ADR 0015 concern | How drafts answer it |
|---|---|
| "The person must never believe money was recorded when it was not" | Drafts are labelled "on this device, not shared" everywhere. They never appear in balances, lists of real expenses, totals or exports |
| "A replay is a new decision under changed facts" | No replay. The person re-submits through the live form after fresh validation |
| "Multi-step writes have no clean replay" | Submission is the ordinary create path (row → receipts → `images` patch) run online, in the foreground |
| "Durable queue must survive sign-out and account switching" | Uid-scoped, with an explicit choice at sign-out |
| "A silent queue is the failure mode" | Nothing is silent: an explicit save, a visible list, an explicit submit |

The proposed ADR 0028 is a short addendum: "A device-local draft that is never sent automatically is not a
write. `assertOnline()` does not apply to it. The coverage test exempts `src/lib/drafts.ts` with that
reason." The coverage test's exemption list requires a reason per entry, by design.

## 5. Offline behaviour

That is the feature. Additionally: the `/expenses/new` shell must be loadable offline. It is precached (B19)
and `check:offline` gains an assertion that `/expenses/new/` renders the form offline for a signed-in
cached session. The form's group and participant pickers populate from the Query cache. If the cache has no
groups yet (a first-ever visit offline), the draft can still be saved with a free-text "Who was it with?"
note, and participants are chosen at submit time.

## 6. Accessibility

- "Save as draft on this device" is a real button, never `aria-disabled` offline (it is the available
  action), and its accessible description explains "not shared until you submit it".
- The back-online notice uses the existing banner live region, announced once (B19d rules), and its Review
  link is focusable.
- The Drafts tab shows its count in text ("Drafts, 2").
- Validation problems on open are listed in an error summary at the top, linked to fields (the GOV.UK
  pattern), and focus moves to it.
- The sign-out dialog's three actions are clearly labelled, and Cancel is the default focus (no destructive
  default).

## 7. Ethics review

| # | Item | Answer |
|---|---|---|
| 1 | Intent | Prevent lost expenses on trips without pretending they were recorded. |
| 2 | No deception | "On this device, not shared yet" on every surface. Drafts never count in balances. |
| 3 | Persistence | One back-online notice per session. A dashboard card while drafts exist. Never auto-submits. |
| 4 | Credibility | No "synced" or "pending sync" icons that imply automatic delivery. |
| 5 | Emotion | None. |
| 6 | Surveillance | Drafts never leave the device until submitted. No telemetry. |
| 7 | Vulnerable groups | On a **shared device**, drafts could reveal spending to the next person. Mitigated by uid scoping, the sign-out choice, encryption at rest and the reset path. |
| 8 | Unintended outcomes | *Drafts accumulate and are forgotten*: the dashboard card and the cap of 20 (saving the 21st asks to delete the oldest). *Storage eviction by the browser*: request `navigator.storage.persist()` after the first draft, and say "Your browser may clear drafts if storage runs low" in help. |

Tier 1 (`risk:high` is not triggered: no schema or RLS change. Owner may still label it, given ADR 0015).

## 8. Risks

| Risk | Mitigation |
|---|---|
| Perceived as an ADR 0015 reversal | Proposed ADR 0028 addendum, owner sign-off before F7a |
| iOS Safari evicts IndexedDB after 7 days without a visit (ITP) | Documented in help, `storage.persist()` requested; drafts are a convenience, not a guarantee |
| Schema drift after an app update | `schemaVersion` + `safeParse` with partial recovery |
| Bundle size | The `drafts.ts` module is small. The Drafts tab chunk is lazy, and `check:budgets` stays green without raising a budget |

## 9. Acceptance criteria

1. Offline, the expense form offers "Save as draft on this device". The draft persists across a reload and
   a browser restart (Playwright persistent context).
2. Drafts are invisible to a different uid on the same device and are removed by local-data reset.
3. Online again, a single notice appears. Nothing is submitted until **Save** is pressed in the opened form.
4. A draft whose participant left the group shows the problem before Save, and Save stays blocked until it is fixed.
5. A submitted draft is deleted only after the write succeeds.
6. Sign-out with drafts shows the three-way dialog, and sign-out still works offline.
7. `offline-write-coverage.test.ts` passes with the documented exemption, and `check:offline` covers the
   offline form.
8. axe, overflow and invariants pass. `npm run check` is green with no budget raised.

## 10. Implementation plan (issues)

### F7a. ADR 0028 addendum + `src/lib/drafts.ts` (`tdd-tier:strict`)
- [ ] ADR text (§4.3); `drafts.ts` (IndexedDB via `idb-keyval`-sized helper or a 1-file wrapper; uid scoping;
      AES-GCM if accepted; cap; schemaVersion); coverage-test exemption with reason; `resetLocalData` hook
- [ ] Tests with `fake-indexeddb`: scoping, cap, encryption round trip, safeParse recovery

### F7b. Expense form: Save as draft, open-from-draft with fresh validation
- [ ] Button states per online/offline; `?draft=<id>` load; validation summary; delete on success
- [ ] `check:offline` extension; Playwright persistence test

### F7c. Drafts list, back-online notice, sign-out dialog
- [ ] Drafts tab and dashboard card; banner message; sign-out pre-dialog; help page section
- [ ] Acceptance: §9

## 11. Decisions for the owner

1. **Accept the ADR 0015 addendum** (drafts are not writes). Recommended.
2. **Scope**: create-expense drafts only (recommended) vs also edits (stale-base conflicts reappear) and
   settlements (a payment attestation as a draft is confusing, so not recommended).
3. **Encrypt at rest**: recommended, with honest copy about what it protects.
4. Keep drafts across sign-out by default, or delete by default.
