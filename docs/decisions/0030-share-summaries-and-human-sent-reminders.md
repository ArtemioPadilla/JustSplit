# 0030 — Share summaries and human-sent reminders: text from rows the viewer already reads, sent by the viewer

## Status

`Proposed`. `risk:high` (plan issue F1b, Track F: the share entry points sit on `/settlements`,
which centinela §5.1 covers, and the feature puts other people's names and amounts into a message
the viewer sends outside the app). Implements F1 phase 1 of
[the F1 spec](../superpowers/specs/2026-11-29-f1-share-summary-and-reminders-design.md) (§3, §5, §6,
§7); the F1a text builders (`src/domain/shareText.ts`) are merged. It changes no schema, no policy
and no existing ADR. It is independent of [ADR 0024](./0024-in-app-reminders.md) (F1c, the optional
in-app copy), which stays undecided; nothing here needs it.

Numbering: the spec and the issue called this record "0024", but 0024 was already taken by the F1c
ADR, so this one takes the next free number.

Date: 2026-11-30

## Context

Settling up happens outside JustSplit: someone reads "Beto owes you 30.00 EUR" and retypes it in a
messaging app, by hand, for every person. JustSplit has no server that can send anything (spec D10:
no Edge Functions, no scheduled jobs), and an automatic reminder is the feature competitors' users
call spammy. What a person needs is a correct, readable, polite message that **they** send.

That puts figures about other people into text that leaves the app, so the questions are: where do
the numbers come from, who can be hurt by the message, and what stops it being used as pressure.

## Decision

### 1. No schema change, no RLS change, no write

F1b adds no table, column, policy, migration, repo or hook, and no code path writes to Supabase.
Every figure comes from the TanStack Query cache the page already holds, through the same domain
functions that page already renders: `balancesWithUser` + `pairwiseSuggestions` (personal view),
`useSuggestions` + `netBalances` (event scope), `balancesWithUser` (friend detail). Names come from
`find_profiles_by_ids`, which returns only co-members. **A summary cannot contain anything the
viewer could not already read on screen**: the RLS argument is that the text is a re-formatting of
rows `select` already returned to this person. The preview is therefore equal to the rows by
construction, and tests compare them.

Reading is not writing, so ADR 0015 does not block it: the dialog opens and works offline from the
cache. Offline (or older than five minutes) the text says "as of 14:05" instead of today's date, so
a stale summary is never presented as current.

### 2. The text is built by pure functions and contains no URL

`src/domain/shareText.ts` (F1a) builds every message; the locale is a parameter. **No output
contains a URL or an id**: "Shared from JustSplit" is plain text, so there is no deep link that
exposes a group and nothing to track. JustSplit never learns whether a message was sent, to whom,
or whether it was opened. There is no telemetry on the share action.

### 3. The sender is a human, through their own app

The primary action is `navigator.share({ title, text })` where it exists, else "Copy message"
(`navigator.clipboard.writeText`), chosen after hydration with `useClientPreference` (no
hydration mismatch). The person can edit the text first; what is sent is what the preview (or their
edit) shows. "Message copied" is announced once, through the shared polite toast store, never a
second live region. Print / Save as PDF is `window.print()` over an `@media print` stylesheet that
shows only the summary as headings and `<th scope>` tables; no PDF library is added.

### 4. What the share-sheet path cannot do: rate-limit

The OS share sheet is the user's own messenger. JustSplit cannot count, slow or refuse what a
person sends there, and **this decision does not pretend otherwise**. The design does not amplify
repetition: no "remind everyone" button for a single debtor, no streaks, no schedule, no
escalating tone (Friendly and Neutral only; "No rush" is in the Friendly default), no red
"overdue" styling. The in-app, server-rate-limited variant is F1c (ADR 0024) and is optional.

### 5. The cool-down is device-local and informs only

After a reminder is shared, this device stores `justsplit:reminded:<scope>:<debtor uid>` = the
**date** (`YYYY-MM-DD`; never a time, never the message), in `localStorage` inside try/catch. For 7
days the dialog says "You reminded Beto on 26 Nov." It never disables or hides the button: the
person stays in control, and an over-eager second reminder is visible to its sender before it is
sent. It is per device, never synced, and the help page says so ("Sharing a summary"). It names
another person, so `clearAuthLogTraces()` removes the whole `justsplit:reminded:` prefix on sign-out
and in "Reset local data" (ADR 0019: nothing of one person survives on a shared device for the
next). It is a courtesy, not a control: clearing site data, or using another device, resets it, and
that is acceptable because it was never a limit.

### 6. Entry points follow the roles

"Remind <name> about <amount>" appears only on a row where the viewer is the **creditor**; "Share
what I owe" only where the viewer is the **debtor**; a row between two other people (event scope)
gets neither. "Share summary" shares the scope on screen. Identity is the session's (`$user`), never
a prop or a query parameter, and the visibility rule is UX, not authorization: the text contains
only what the viewer could already read (§1). "Include my payment details" is out of scope (F4 is
not built).

### 7. Alternatives rejected

- **A share link with a token.** A link to the group's data is exactly the id-bearing, trackable URL
  this decision forbids, and would need a table and policies.
- **Automatic or scheduled reminders.** Needs a backend (spec D10), and is the spam pattern.
- **A server-enforced cool-down in this issue.** That is F1c's weekly unique index; F1b ships without
  a schema.
- **Hiding the button during the cool-down.** Turns an informing note into a control, and a dead
  end for someone with a legitimate second reason to write.

## Consequences

**Positive** — a correct message instead of a retyped one; no new attack surface (no table, no
policy, no endpoint, no URL); works offline; one dialog serves four entry points; zero telemetry.

**Negative** — the share-sheet path cannot be rate-limited, so a person can still send the same
reminder ten times (the cool-down note only makes that visible to them). The cool-down is lost with
the device's storage. The summary is a screenshot of balances at one instant: two members can send
two different "as of" figures if their views differ (the F1a "Based on the expenses shared with me"
line is available, and F1b passes it only where a page already knows its view is partial; no page
has that signal yet, so it is never set today).

**Neutral** — the lazy dialog stays out of the pages' static JS (`check:budgets` unchanged, no budget
raised); the arrow "→" in the sent text is kept until the owner decides the "pays" question (spec
§11.4); group detail has no ledger view yet (D7), so it has no entry point.

## Stakeholder Analysis

| Stakeholder                                                | Impact                                                                                                                                                                                                                                                                     | Mitigation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The creditor (the person owed, who sends a reminder)       | Gets a ready-made, editable, polite message and a correct amount, with less awkwardness than writing it. Can also send it too often, or to the wrong chat, because the share sheet is theirs.                                                                              | The preview shows exactly what leaves; the default tone is Friendly with "No rush"; there is no urgent or "firm" tone; the "You reminded Beto on 26 Nov" line makes repetition visible before it happens; the amount is "as of" a date or time, with the conversion caveat, so a disputed number can be checked.                                                                                                                                                                                                                                                                                 |
| The debtor (the person who owes, who receives or sends)    | Receives a message under the creditor's name with an amount they may dispute; may feel pressure. Can answer with "Share what I owe" to confirm the amount before paying, so either side can start the conversation.                                                        | No guilt, shame or deadline wording; "If something looks off, tell me and I'll check" is in the Friendly text; the text says it is per JustSplit's arithmetic over the group's own entries, not an official claim (settlements are member attestations, ADR 0014); no emoji or mood; nothing is sent by JustSplit, so the debtor is never contacted by the app.                                                                                                                                                                                                                                  |
| A third party in the group (Carla, on a summary she is in) | A group or trip summary names her and her balance, and goes to people she did not choose, through a channel JustSplit cannot see or recall. Nothing in it is new to the sender, who could already read it, but now it lives in a chat.                                     | The preview states "Anyone you send this to can read these names and amounts." before sending; the sender can edit or drop lines (including "Include each expense", off by default); the text contains only data the sender already reads under RLS, so it exposes nothing the app did not already show them; no URL or id means no link that outlives the chat or reaches anyone else. Residual risk accepted: once sent, it is outside our control.                                                                                                                                            |
| A partner in a financially controlling relationship        | Money between partners can be a vector of coercion; a tool that makes it effortless to send repeated payment demands could be used to monitor or pressure. A reminder can arrive as one more demand, and a "what we owe" summary can become a record kept against someone. | There is no automatic or scheduled reminder, no "remind all", no escalating tone and no read receipt, so the app creates no surveillance signal and no pattern of pressure; the sender sees their own repetition (cool-down note); the recipient is never notified by JustSplit and never has an in-app card to dismiss; the text is neutral on request and has no urgency or shame. Not solved: nothing here can stop a person repeating a message in their own messenger, and that is stated in §4. The optional in-app variant (ADR 0024) must be reviewed against this row before any build. |
| Future contributors                                        | A new view that wants to share figures could compute its own and disagree with the page, or add a link, an id or a send-on-behalf path.                                                                                                                                    | One builder module (`domain/shareText.ts`) and one dialog (`ShareSummaryDialog`); entry points reuse the page's own figures; tests pin "preview = rows", the no-URL rule over every template, no Supabase write, and that the dialog stays lazy (`lazy-boundaries.test.ts`).                                                                                                                                                                                                                                                                                                                     |

## Supersedes

None.

## References

- Spec: `docs/superpowers/specs/2026-11-29-f1-share-summary-and-reminders-design.md` (§3, §4.1, §5,
  §6, §7, §9, §10 F1b); sketch `docs/design/sketches/f1-share-summary/index.html` (direction A,
  plus B's per-row "Remind")
- App: `src/domain/shareText.ts`, `src/components/features/settlements/ShareSummaryDialog.tsx`
  (shell) and `ShareSummaryDialogImpl.tsx`, `share-scope.ts`, `src/lib/reminder-cooldown.ts`,
  `src/lib/query-cache-key.ts` (`clearAuthLogTraces`), the `@media print` block in
  `src/styles/global.css`
- ADR 0014 (settlements are attestations), ADR 0015 (writes need a connection; reads do not),
  ADR 0019 (local state is cleared with the session), ADR 0020 and 0021 (decimals; a debt in its own
  currency), ADR 0024 (the optional in-app variant, F1c)
- `.claude/checklists/ethics.md`; issue #77
