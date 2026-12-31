# 0034 — Groups, expenses, settlements and events on CyberEco hub groups

## Status

`Proposed`

Date: 2026-12-26

## Context

JustSplit has no users yet (owner, 2026-12-26), so it can start directly on the hub's group records (hub ADR-015) instead of copying data: nothing moves, and ADR 0033's copy step is not needed. The owner chose to keep everything inside groups, because that is what the hub holds today.

The hub differs from JustSplit's own database in five ways that shape this:

- Records always belong to one group. There is no expense, settlement or event without a group.
- Records are never deleted; every change is a new version. A group ends when its last member leaves.
- People are named by a member id that is different in every group (no linking across groups), and member ids never go inside a record's JSON: who paid, who owes and who settles with whom are refs, with amounts in integer minor units.
- A group starts with its creator only; everyone else joins with an invite.
- There are no files (receipts), friendships or profile lookups.

## Decision

1. **A `StorageAdapter` over `@cyber-eco/sdk/groups`** (`src/lib/data/hub/`), so the repos, hooks and pages do not change. `adapter.ts` uses it when the build sets `PUBLIC_JUSTSPLIT_BACKEND=hub`; the default stays JustSplit's own Supabase. It loads with `import()` (`LazyHubAdapter`), outside every page's static JS budget.
2. **What maps where.** `expense_groups` are hub groups (settings keep JustSplit's own id, type and description); members and the `admin` role come from the group's members. `expenses`, `settlements` and `events` are records of types `expense` (refs `payer`, `share`), `settlement` (refs `from`, `to`) and `event`. Amounts convert by the currency's exponent and are never rounded: a value the currency cannot hold is refused.
3. **Ids.** JustSplit keeps the ids it makes before writing: stored as `clientId` (records) or in the group's settings, shown to the app as the row's id, and used as the record's idempotency key, so a retried create writes once.
4. **Who is who.** The signed-in person's member id in each group is shown as the app's current user id; everyone else keeps their per-group member id. Nothing the hub stores carries a JustSplit user id.
5. **Deleting.** Deleting an expense, settlement or event writes a new version with `voided: true` (hub PR 220 added `voided` and `voidReason` to the catalog); voided records are hidden. Deleting a group leaves it.
6. **Not on the hub yet, refused with `HubUnsupportedError`:** rows without a group, receipts, itemized expenses (their items name people inside the JSON), friendships, profile lookups, adding or removing other members without an invite, and removing an admin.
7. **Consent.** A member records which groups notice they accepted. Until that notice exists (`PUBLIC_CYBERECO_GROUPS_NOTICE_VERSION` and `_SHA256`), creating a group refuses; the adapter never sends a made-up one.
8. **Live data** is polled (every 15 s by default): the hub's API is pull-only.

9. **Group links** use hub invites: single-use, valid up to 7 days, carried as `/join/#hub=TOKEN~EXPIRES` because a hub token does not fit JustSplit's `XXXX-XXXX-XXXX-XXXX` codes. The join page reads the expiry from the link (a hub invite cannot be looked at without spending it) and joins under the profile name. The hub does not list a group's invites, so the links list is empty there.

10. **Sign-in with CyberEco only.** On the hub backend `authAdapter` is `CyberEcoAuthAdapter`: sign-in and sign-up go to the hub (one button on `/auth/signin/` and `/auth/signup/`), the session is the SDK's, and the current user's id is the CyberEco account's `sub`. Password, name and picture are changed at CyberEco. JustSplit's own profile (preferences) is kept on the device (`LocalProfileStore`) until it moves to the hub's App Data `preferences` collection.

To turn it on, a build sets `PUBLIC_JUSTSPLIT_BACKEND=hub`, `PUBLIC_CYBERECO_CONNECT=true` (so the CSP lets the hub in) and the groups notice, once it exists, after the hub's production project answers again.

Sign-in reuses an open CyberEco session: on the hub backend, `/auth/signin/` goes to CyberEco without a click, and the hub sends a person already signed in at cybere.co straight back (first-party app: no code, no consent screen). It waits for the button right after a sign-out here and for a minute after an automatic try, so neither an open session nor a failure can loop.

## Consequences

**Positive** — the hub becomes JustSplit's only shared store with no migration; the app's code above the data layer is untouched; a group's history is kept.

**Negative** — while the backend is `hub`, the features in (6) do not work, and live updates arrive up to one poll late. Until sign-in moves to CyberEco, `hub` mode needs both sign-ins.

**Neutral** — the Supabase backend stays the default until the owner switches the build.
