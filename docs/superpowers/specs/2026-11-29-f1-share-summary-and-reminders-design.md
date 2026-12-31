# F1 — Share a settle-up summary, and send a reminder a person writes — Design spec

**Status:** proposed (2026-11-29) · **Owner:** @ArtemioPadilla · **Roadmap:** `docs/planning/2026-12-feature-roadmap.md` (rank **1 of 9**) · **Track:** F (post-migration features; issue ids `F1a`…) · **Sketches:** `docs/design/sketches/f1-share-summary/`

> Design only. Nothing here is implemented, and no application code changed in the PR that adds
> this file. Section 11 lists the decisions the owner must make before an issue is filed.

## 1. Problem and evidence

Settling up is the one moment every group must reach, and today it happens **outside** JustSplit:
somebody opens `/settlements`, reads "Beto owes you 30.00 EUR", and then retypes that in WhatsApp,
by hand, for every person. Nothing in the app helps that message get written or be correct.

- **Original product docs.** `docs/requirements/functional-requirements.md` §Notifications asks that
  users "receive notifications for new expenses, payments, and updates" and §Reporting that they
  "generate reports summarizing expenses for a specific period or group" and "export … CSV or PDF".
  Today only CSV exists (`ExportCsvButton`, B17a). User story 10 ("export expense reports … for
  sharing with others") is half-met.
- **Competitors** (roadmap §2). Splitwise has a manual "Send reminder" (in-app/email). Settle Up has
  **automatic** reminders, which reviewers call spammy. Tricount has a payment-request link per person,
  but **removed** its CSV and PDF export in the bunq migration, and losing export is the main reason
  its users leave. Splid offers a free PDF summary. **None offers a shareable summary that is
  correct, readable and polite by construction.**
- **Architecture fact.** JustSplit has no server that can send anything. Spec D10 allows "no Edge
  Functions, no scheduled jobs, nothing that creates or mutates business rows". So any push or
  e-mail reminder would need a new backend and a spec amendment. A summary **the user sends
  themselves** through the OS share sheet needs none of that, and it is also the more ethical
  design (§7).

## 2. User stories

1. As someone **owed money** after a trip, I want to share one clear message with the whole group
   ("Here's how we settle the Lisbon trip"), so I don't write it by hand and nobody disputes the
   arithmetic.
2. As someone **owed money by one person**, I want a ready-made, friendly reminder to that person
   that I can edit before sending, so I can ask without it feeling awkward.
3. As someone who **owes money**, I want to share "here's what I owe" with the person I owe, so I
   can confirm the amount before I pay.
4. As a **couple or household** member, I want a monthly "where we stand" summary I can send to my
   partner or flatmates.
5. As a recipient **without the app**, I want the message to be understandable on its own (names,
   amounts, currency, date), with no login wall, so I can act on it.
6. As a **privacy-conscious** member, I want to see exactly what a summary contains before it leaves
   my device, with no hidden link that exposes the group.
7. As a **power user**, I want a printable (PDF) version of a group or trip summary for my records.

## 3. UX flow

### 3.1 Entry points

| Where | Control | Scope |
|---|---|---|
| `/settlements` (all, `?event=`, and `?group=` once issue D7 lands) | **Share summary** in the header next to the scope title | the scope on screen |
| `/settlements`, each suggestion row where the viewer is the **creditor** | **Remind** (icon + text) | one pair: debtor → viewer |
| `/settlements`, each row where the viewer is the **debtor** | **Share what I owe** | one pair: viewer → creditor |
| Event detail (trip), group detail | **Share summary** in the overflow menu | that event or group |
| Friend detail (`/friends/<id>`) | **Remind** when the friend owes the viewer | the pair, all shared rows |

### 3.2 The share sheet (one dialog, three steps on one screen)

1. **Preview.** A `ui/dialog` (a sheet at 375px, a centred dialog at 1280px) shows the message
   exactly as it will be sent, in a read-only `<pre>`-like block with real line breaks. Under it
   there are three toggles, each defaulting to the conservative choice:
   - *Include each expense* (off; on adds up to 20 lines "· Dinner — 90.00 EUR, paid by Ana").
   - *Include my payment details* (off; on only when F4 is merged and the viewer saved a handle).
   - *Tone* for a reminder: **Friendly** (default) / **Neutral**. There is no "firm" or "urgent" tone
     (§7, item 2).
2. **Edit.** "Edit message" turns the preview into a `textarea` pre-filled with the text. The
   person's edits are sent verbatim. Nothing is stored.
3. **Send.** The primary button is **Share…**. It calls `navigator.share({ title, text })` where
   available (mobile, Safari, Chromium on Windows and ChromeOS). Otherwise it is **Copy message**
   (`navigator.clipboard.writeText`) with a polite live-region confirmation ("Message copied").
   Secondary actions: **Print / Save as PDF** (summary only, see 3.4) and **Cancel**.

There is **no** "send from JustSplit" and no automatic sending: the person's own messaging app
sends it, under their name, to the recipients they pick there.

### 3.3 Message templates (English, the current UI language; `es` copy follows the D1 `useLocale()` when it lands)

Group or trip summary (all balances, settle-up suggestions from `ledger.ts` + `settlements.ts`):

```
Lisbon trip, settling up (as of 29 Nov 2026)
Total spent: 1,240.00 EUR across 18 expenses

Suggested payments:
• Beto → Ana: 112.50 EUR
• Carla → Ana: 47.25 EUR
• Carla → Dani: 20.00 EUR

Balances: Ana +159.75 · Dani +20.00 · Beto −112.50 · Carla −67.25
Amounts converted to EUR at the day's rates; settled payments already subtracted.
Shared from JustSplit
```

Reminder, **Friendly** (creditor → one debtor):

```
Hi Beto! Quick note from JustSplit: for the Lisbon trip, your share comes to 112.50 EUR to me
(Ana). No rush. Whenever suits you. If something looks off, tell me and I'll check.
```

Reminder, **Neutral**:

```
Lisbon trip: 112.50 EUR from Beto to Ana (as of 29 Nov 2026), per JustSplit.
```

"What I owe" (debtor → creditor): `Lisbon trip: I owe you 112.50 EUR (as of 29 Nov 2026). Sending it
soon.` The last sentence is removable in the edit step.

Rules: amounts use `Intl.NumberFormat` with the viewer's locale and the ISO code, in the currency's own
decimals (`decimalsFor`, ADR 0020: "124,000 JPY", never "124,000.00 JPY"). Totals and balances are in the
scope's display currency. A suggested payment, a reminder and a "What I owe" note whose debt is in one
currency (`PairwiseSuggestion.native`, ADR 0021) state **that** currency and amount, which is what the payment
dialog records, with the display value in brackets ("2,000 JPY (about 13.40 USD)"). Names come from
`find_profiles_by_ids` (already loaded by the island). Dates use the viewer's locale. A summary
**never contains a URL to the app's data**. "Shared from JustSplit" is plain text, not a link, so
there is no tracking and no deep link that would expose ids (an id-free marketing link to the
landing page is an owner decision, §11).

### 3.4 Printable summary

**Print / Save as PDF** opens `window.print()` on a print stylesheet of the same summary. It is
an `@media print` block in the island's CSS, so no PDF library is added and the page budgets are
unchanged. The browser's own "Save as PDF" covers requirement §Reporting "PDF".

### 3.5 Reminder cool-down (client-side, honest about it)

After a reminder for a pair is shared, the device remembers `justsplit:reminded:<scope>:<uid>` =
the date (localStorage, try/catch). For **7 days** the Remind button stays available but shows a
quiet line under it: "You reminded Beto on 26 Nov." The cool-down informs; it does not block. The
person stays in control (ethics item 3), and an over-eager reminder is visible to its sender before
it is sent again. It is per device and never synced, and the copy says so in the help page. The key carries the signed-in
user's id and is removed by `signOut()` and "Reset local data" with the rest of that person's local state
(ADR 0019: nothing of one person survives on a shared device for the next).

### 3.6 Optional phase 2: in-app reminder notes (F1c, owner decision §11.2)

A reminder the recipient also sees **inside** JustSplit ("Ana sent a reminder about the Lisbon trip ·
112.50 EUR · Dismiss"), as a dismissible card on their dashboard. This needs a table (§4.2) and
is the only part of F1 that touches the schema. Without it, F1 is fully client-side.

## 4. Data model and RLS

### 4.1 Phase 1 (F1a, F1b): no schema change, no RLS change

Every number in a summary comes from rows the viewer can already `select` (`uid = any(member_ids)`
on `expenses`/`settlements`/`events`/`expense_groups`) and from `netBalances` /
`pairwiseSuggestions` over the TanStack Query cache the island already holds. Names come from
`find_profiles_by_ids`, which already returns only co-members. **A summary cannot contain anything
the viewer could not already read on screen.** That is the RLS argument, and the tests in §9 pin it.

One subtle consequence of the spec D9 visibility rule ("a member added later does not see older
rows until an admin re-shares them") must be visible in the text: the summary is computed over the
viewer's rows. When the island knows the viewer's view is partial (the D5 hint condition), the
summary adds the line *"Based on the expenses shared with me."* Otherwise two members could share
two different "truths".

### 4.2 Phase 2 (F1c, `risk:high`): `reminders` table

```sql
create table public.reminders (
  id            text        primary key,
  from_user_id  text        not null,
  to_user_id    text        not null,
  group_id      text        references public.expense_groups (id) on delete cascade,
  event_id      text        references public.events (id) on delete cascade,
  amount        numeric(14,2) not null check (amount > 0),
  currency      char(3)     not null,
  message       text        check (char_length(message) <= 500),
  member_ids    text[]      not null,
  dismissed_at  timestamptz,
  created_by    text        not null,
  extra         jsonb       not null default '{}'::jsonb,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint reminders_distinct check (from_user_id <> to_user_id),
  constraint reminders_pair check (member_ids = array[from_user_id, to_user_id])
);
create unique index reminders_one_per_pair_per_week
  on public.reminders (from_user_id, to_user_id, coalesce(group_id, ''), coalesce(event_id, ''),
                       (date_trunc('week', created_at at time zone 'UTC')));
```

| Command | Policy |
|---|---|
| select | `uid = any(member_ids)` |
| insert | `created_by = uid` ∧ `from_user_id = uid` ∧ `member_ids = {from,to}` ∧ the membership mirror (spec D10): when `group_id` is set, both parties ∈ the group's `member_ids`; when `event_id` is set, both ∈ the event's; otherwise an accepted friendship between them |
| update | `using`: `uid = to_user_id`; `guard_reminders` rejects any change except `dismissed_at` (null → a timestamp) |
| delete | `uid = from_user_id` (the sender can withdraw) |

- **The unique index is the server-side rate limit.** One reminder per sender per recipient per scope
  per ISO week. RLS cannot count, but a unique index can. A second reminder that week is a `23505`,
  which the island turns into "You already reminded Beto this week."
- **A mute** is a recipient preference `profiles.preferences.mutedReminderSenders: string[]`. It is
  own-row and therefore cannot be read by senders. The recipient's dashboard filters on it, so the
  sender is never told they are muted (that would be a social signal). Owner decision §11.3: a
  global "don't show me in-app reminders" toggle instead or as well.
- `amount` is an attestation by the sender, like a settlement (ADR 0014 trust statement): the card
  says "Ana says you owe 112.50 EUR" plus "See balances", which opens the real ledger. It never says
  "you owe".
- Realtime: add to `supabase_realtime` in the same migration (spec D10 rule). The SchemaMap gains a
  `reminders` entry, and `batch_write`'s fixed `case` gains an arm. Plan B5a tests pin both.
- B2b suite: member / non-member / anonymous × select/insert/update/delete; the weekly uniqueness;
  a recipient cannot change `amount`; a third party cannot insert a reminder naming two other users.

## 5. Offline behaviour

Phase 1 is a **read**, so it works offline from the Query cache (ADR 0015 §3: "Reads are
untouched … exports"). The share sheet works offline: `navigator.share` hands the text to the OS,
and the messaging app queues it under its own rules, not ours. The preview carries the cache's age
when the cache is older than the last refetch window: *"Balances as of 14:05 (offline)."* The
message then states "as of" with that time instead of today's date, so a stale summary is never
presented as current.

Phase 2's `reminders` insert is a write. `useCanWrite()` gates the in-app variant (`aria-disabled`
plus the shared sentence), and the repo calls `assertOnline()` first.
`offline-write-coverage.test.ts` picks both up automatically. The share-sheet path stays available
offline, so a person is never left with nothing.

## 6. Accessibility

- The dialog is a Base UI `Dialog` with a labelled title ("Share Lisbon trip summary"). Focus moves to
  the preview on open and returns to the trigger on close.
- The preview is a focusable region (`role="region"`, `aria-label="Message preview"`,
  `tabindex="0"`), so screen-reader users can read it line by line. Arrows (→) are written in the
  text as "to" for the screen-reader variant: the visible text keeps "→", but the region's
  accessible rendering uses an `aria-hidden` arrow plus a visually hidden "pays". The **sent** text
  uses "→", which messaging apps read aloud as "right arrow". Owner decision §11.4: use "pays"
  instead in the sent text.
- Toggles are `ui/switch` with visible labels. The tone choice is a `radio-group`.
- "Message copied" is announced through the existing polite toast region (B17b), exactly once. The
  B19d double-announcement check covers it.
- At 375px the dialog is full-height, with the primary action sticky at the bottom and ≥ 44×44 px
  targets. Text wraps, so the 375px overflow check in `test:live` stays green.
- Remind buttons carry the full context in their accessible name: "Remind Beto about 112.50 EUR".
- The print stylesheet uses real headings and a table with `<th scope>`, so the "Save as PDF" output
  is tagged.

## 7. Ethics review (`.claude/checklists/ethics.md`)

| # | Item | Answer |
|---|---|---|
| 1 | Intent declared | Helps people **close loops on shared money with less social friction**, for the benefit of both creditor and debtor. JustSplit gains nothing measurable: no engagement metric, no growth loop. |
| 2 | No deception, no coercion | No urgent, guilt or shame wording; the tones are Friendly and Neutral only. "No rush" is in the friendly default. No fake scarcity or deadlines. The text is fully editable, and the sender sees exactly what is sent. Amounts are labelled "as of" with the conversion caveat. The in-app variant says "Ana says…", never "you owe". |
| 3 | Asymmetric persistence justified | **Nothing is automatic.** Every reminder is one human action. Phase 2: one per pair per week (server-enforced), recipient dismiss and mute, sender withdraw. No escalating reminders and no re-notifications. |
| 4 | Borrowed credibility honest | "per JustSplit" refers only to arithmetic over the group's own entries. The footer says settlements are recorded by members, not verified (ADR 0014). No "official", no badges. |
| 5 | Emotional cues reciprocal | No emoji or mood in the default text. A debtor can answer "Share what I owe", so either side can initiate. |
| 6 | Surveillance overt and supportive | No telemetry and no read receipts. We never learn whether a summary was sent or opened (no link to track). The cool-down is local and visible to the sender. Phase 2 stores `dismissed_at`, but **senders never see it** (it is not in the sender's view; the policy allows select, and the island does not render it; owner decision §11.3 on whether to null it for senders through a view). |
| 7 | Vulnerable groups | Money between partners can be a vector of **financial control or abuse**. Mitigations: there is no auto-reminder, the weekly cap applies, mute is invisible to the sender, and dismissing is silent. Non-native readers get short sentences with no idioms in Neutral. Anxious users get "No rush" by default and no red "overdue" styling anywhere. |
| 8 | Unintended-but-predictable outcomes | *Harassment by repeated sharing*: the share-sheet path cannot be rate-limited (it is the user's own messenger). The design does not amplify it (no streaks, no "remind all" button for a single debtor) and the weekly cap covers the in-app path. *Disputed numbers*: the "Based on the expenses shared with me" line, "as of" dates and the expense breakdown toggle. *A summary posted publicly* exposes names and amounts, so the preview states "Anyone you send this to can read these names and amounts." |

Tier: F1a/F1b are tier 1 (items 1, 7, 8); F1c is tier 2 (`risk:high`: new table + RLS).

## 8. Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| `navigator.share` is missing on desktop Firefox and Linux Chromium | certain | Copy fallback; the button label follows feature detection (`Share…` vs `Copy message`), detected after hydration (`useClientPreference`) to avoid a hydration mismatch (#418, B6b) |
| Two members share contradictory summaries (partial visibility, spec D9) | medium | The "Based on the expenses shared with me" line, plus the D5 re-share action |
| Multi-currency rounding makes the summary disagree with what is on screen | low | Same `netBalances` and formatter as the island; a test compares the summary lines with the rendered rows |
| Stale cache presented as current | medium | "as of <time>" from `dataUpdatedAt` |
| Phase 2 is used to pressure people | medium | Weekly unique index, mute, dismiss, no escalation; tier-2 review |
| Bundle growth on `/settlements` | low | The dialog is a `LazyDialog` (B19b pattern); `check:budgets` must stay green without raising a budget |

## 9. Acceptance criteria

1. From `/settlements` for an event with ≥ 3 members, **Share summary** opens a preview whose
   suggested payments and balances equal the rendered rows, character for character in amounts.
2. **Remind** appears only on rows where the viewer is the creditor. **Share what I owe** appears
   only where the viewer is the debtor. Neither appears on rows between two other people.
3. The sent text equals the previewed or edited text. No URL containing an id ever appears (a
   regex test over every template).
4. Without `navigator.share`, the primary action is **Copy message**, and a successful copy is
   announced once.
5. Offline, the dialog opens from the cache and the text says "as of <time>".
6. The print view renders the summary table only (no header/nav/FAB), light theme, with tagged
   headings.
7. The 7-day "You reminded <name> on <date>" line appears after a reminder is shared on that device
   and never blocks the button.
8. axe has no violations in the dialog in light and dark at 375px and 1280px. The `test:live` walk
   includes the dialog, and the accessibility-tree invariants hold.
9. `npm run check` is green with no budget raised.
10. (F1c) The RLS suite proves: a member can insert a reminder only as sender, for a co-member; the
    second reminder in a week fails; the recipient can only set `dismissed_at`; non-members and anon
    see nothing.

## 10. Implementation plan (issues)

### F1a. Domain: summary and reminder text builders (`tdd-tier:strict`)
- [ ] `src/domain/shareText.ts`: pure `buildScopeSummary(scope, balances, suggestions, names,
      { includeExpenses, asOf, partial, locale })`, `buildReminder(pair, tone, …)`,
      `buildOwedNote(pair, …)`. No DOM, no `Intl` defaults leaking (locale passed in)
- [ ] Tests: fixtures from `ledger.test.ts` (3- and 4-person trips, multi-currency, partially
      settled, fully settled ("Everyone is settled up 🎉" is **not** used; plain "Everyone is
      settled up.")); a no-URL regex over every output; the 20-line cap on the expense breakdown;
      the "Based on…" line when `partial`
- [ ] Acceptance: pure code; `npm run check` green

### F1b. `ShareSummaryDialog` + entry points + print stylesheet
- [ ] `src/components/features/settlements/ShareSummaryDialog.tsx` behind `LazyDialog`; preview,
      edit, tone, toggles, Share/Copy detection after hydration; cool-down line (localStorage,
      try/catch, keyed by scope and uid)
- [ ] Entry points: `SettlementsIsland` header and rows, event and group detail overflow,
      friend detail
- [ ] `@media print` summary view; help page section "Sharing a summary" stating the cool-down is
      per device
- [ ] `/showcase`: `ShareSummaryDialog` with fixture data
- [ ] Tests: entry-point visibility per role (creditor/debtor/third party); preview = rows; copy
      fallback; announcement once; offline "as of"; print view snapshot
- [ ] `test:live`: open, copy, close on a signed-in trip; axe + overflow + invariants
- [ ] Acceptance: §9 items 1–9. Ethics tier 1

### F1c. (owner decision §11.2) In-app reminder notes (`risk:high`, `tdd-tier:strict`)
- [ ] Migration `<next timestamp>_reminders.sql` (dbmate, `db/migrations/`): table, policies, `guard_reminders`, unique index, Realtime,
      `batch_write` arm; SchemaMap entry + contract test
- [ ] B2b RLS cases (§4.2); ADR `0024-in-app-reminders.md` with Stakeholder Analysis (creditor,
      debtor, partner in a controlling relationship, group admin)
- [ ] `repos/reminders.ts` (`send`, `dismiss`, `withdraw`, each `assertOnline()` first);
      `useIncomingReminders()`; dashboard `ReminderCard`; mute list in Profile → Notifications
- [ ] Share dialog gains "Also show it in JustSplit" (off by default)
- [ ] Acceptance: §9 item 10; the coverage test lists the new writers; ethics tier 2

**Order:** F1a → F1b (shippable alone) → F1c (optional). F4 adds the "Include my payment details"
toggle when it lands.

## 11. Decisions for the owner

1. **Footer text**: plain "Shared from JustSplit" (recommended) vs a link to `split.cybere.co`
   (growth vs a mild ad inside a personal message).
2. **Phase 2 in-app reminders (F1c)**: build or not. The recommendation is to ship F1a/F1b, then
   decide on evidence.
3. **Mute model** for F1c: per-sender mute (recommended) and/or a global off switch, and whether
   `dismissed_at` must be hidden from the sender at the database level (a view or column split) or
   only in the UI.
4. **Arrow vs "pays"** in the sent text.
5. **Cool-down length** (7 days proposed).
