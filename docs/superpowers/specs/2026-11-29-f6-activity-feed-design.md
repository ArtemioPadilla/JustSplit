# F6 — Activity feed: who added, changed or removed what — Design spec

**Status:** proposed (2026-11-29) · **Owner:** @ArtemioPadilla · **Roadmap:** `docs/planning/2026-12-feature-roadmap.md` (rank **6 of 9**) · **Track:** F (issue ids `F6a`…) · **Requires (phase 2):** proposed ADR 0021, an amendment to spec D10's server-code allowance

> Design only; no application code changed. Phase 1 needs no schema change. Phase 2 adds an
> append-only audit table written by triggers.

## 1. Problem and evidence

Balances change and nobody knows why. "I was owed 40, now it's 25. Who changed what?" Today
JustSplit cannot answer: rows carry `created_by` and `updated_at` but not **who** updated, and a
deleted expense vanishes for everyone without a trace. Shared money needs an audit trail to be
trusted, and trust is the product.

- **Original product docs.** User story 6: "receive real-time updates when new expenses are added or
  payments are made". Functional requirements §Notifications: "notifications for new expenses, payments, and
  updates within their groups". The feature matrix lists "comments on expenses" (Could Have).
- **Competitors** (roadmap §2). Splitwise's activity feed is central to its UX. Settle Up has
  per-change notifications and history export. Splid groups entries by date. Tricount has a single shared list. Only Splitwise
  gives a cross-group "what changed" view, and its restore of deleted expenses is unconfirmed.
- **Architecture fact.** Realtime already delivers changes (B5a), but only as a cache refetch. Nothing is
  shown to the person, and deletes carry only an id (spec D10: no `replica identity full`).

## 2. User stories

1. As a **member**, I want a feed of recent activity across my groups and events ("Beto added Taxi,
   24.00 EUR, in Lisbon trip · 2 h ago"), so I notice changes without opening every group.
2. As a **creditor**, I want to see when someone recorded a payment to me.
3. As a **member**, I want to know **who edited** an expense and what changed (amount 30 → 24), and **who
   deleted** one.
4. As a **group member**, I want a per-group and per-expense history.
5. As a **returning user**, I want "New since your last visit" to be clear without a nagging badge count.

## 3. UX flow

- **`/activity`** (new route, one island): a reverse-chronological list grouped by day, with filters
  *All / Groups / Events / Payments* and a scope picker. It is linked from the signed-in navigation
  (B6b) as "Activity".
- **Dashboard**: a "Recent activity" card (latest 5) replaces nothing. It sits beside Recent expenses.
- **Expense detail**: a "History" disclosure listing that row's entries.
- **Group/event detail**: an "Activity" tab or section filtered to the container.
- **New since last visit**: entries newer than the device's stored `lastSeenActivityAt` get a quiet dot
  and a "New" divider. There is **no numeric badge in the nav and no push** (§7). Opening `/activity`
  updates the marker.

Entry examples:

```
Today
● Beto added "Taxi" · 24.00 EUR · Lisbon trip                       14:02
● Carla edited "Dinner" · amount 90.00 → 84.00 EUR · Lisbon trip    13:40
  Dani recorded a payment · Dani → you · 47.25 EUR                   09:15
Yesterday
  Ana removed "Museum tickets" · 36.00 EUR · Lisbon trip            [details]
```

## 4. Data model and RLS

### 4.1 Phase 1 (F6a): derived feed, no schema change

The feed is computed from rows the viewer can already read: `expenses`, `settlements`, `events`,
`expense_groups` (`uid = any(member_ids)`). Each row yields "created" (`created_at`, `created_by`) and,
when `updated_at > created_at + 1 min`, "edited" with **no actor** ("Dinner was edited"). Deletes do not
appear. That is honest and limited, and it ships the UI.

### 4.2 Phase 2 (F6b, `risk:high`): `activity` table written by triggers

```sql
create table public.activity (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  actor_id    text        not null,                 -- (select auth.uid())::text at write time
  action      text        not null check (action in ('insert','update','delete')),
  entity      text        not null check (entity in ('expense','settlement','event','group')),
  entity_id   text        not null,
  group_id    text,
  event_id    text,
  member_ids  text[]      not null,                 -- old ∪ new member_ids of the row
  summary     jsonb       not null                  -- whitelisted fields only, see below
);
create index activity_member_ids_gin on public.activity using gin (member_ids);
create index activity_entity_idx on public.activity (entity, entity_id, at desc);
alter table public.activity enable row level security;
revoke insert, update, delete on public.activity from anon, authenticated;
```

- **Writer**: one `after insert or update or delete` trigger per business table, calling
  `log_activity()` (`security definer`, `set search_path = public, pg_temp`) that inserts one row.
  Only rows written with a JWT are logged (`auth.uid()` not null); maintenance by `postgres` is not.
- **`summary` is a whitelist, never the whole row**: expenses `description, amount, currency, date`
  plus, for updates, `changed: { field: [old, new] }` restricted to `description, amount, currency,
  date, paid_by, split_type` and a `splitsChanged: true` flag (no split contents). Settlements:
  `from_user_id, to_user_id, amount, currency`. Events and groups: `name`, plus membership changes as
  `membersAdded`/`membersRemoved` id lists. No notes, images, items or receipts.
- **Policies**: select `uid = any(member_ids)`; no insert, update or delete policy (the definer trigger is the
  only writer). `member_ids` = old ∪ new, so someone removed from a row in that very edit still sees that
  it happened, and members see a deletion (the delete payload's `old.member_ids`).
- **Retention without a scheduled job** (spec D10 forbids jobs): the trigger deletes the oldest
  activity rows for the same `group_id` (or the actor, for ungrouped rows) beyond 2,000, and any older
  than 400 days, in the same statement, bounded by an indexed `limit`. Owner decision §11.2.
- Realtime: added to the publication, so the feed live-updates. Not a SchemaMap collection for writes. It is
  read through the adapter's query path (read-only SchemaMap entry; `batch_write` has **no** arm, and a
  test asserts it).
- **The spec D10 amendment** (ADR 0021): a trigger that writes a non-business, append-only audit row. It
  never creates or mutates business rows. It is the audit counterpart of the existing guard triggers.

### 4.3 Account deletion

`actor_id` is a uid. After account deletion, names stop resolving through `find_profiles_by_ids` and
render as "A former member". Summaries keep descriptions and amounts, as the expenses themselves did
before deletion. Owner decision §11.3: also scrub `actor_id` on account deletion (needs a hook in the
deletion path, ADR 0012).

## 5. Offline behaviour

A read: the cached feed renders offline with "as of <time>". The `lastSeenActivityAt` marker is
device-local (localStorage), so updating it is not a data-layer write and works offline. No writes.

## 6. Accessibility

- The feed is a `<ol>` per day under `h2` day headings. Each entry is one sentence ("Beto added Taxi, 24 euros,
  in Lisbon trip, at 14:02"). Time uses `<time datetime>`.
- "New" is a visible text divider plus visually hidden text on the dot ("new"), never colour alone.
- **Live updates are not announced one by one.** A single polite "3 new updates" button appears at the top
  ("Show 3 new updates"), so screen-reader users are not interrupted and the list does not shift under the
  cursor. That respects B19d's no-double-announcement rule.
- Filters are a labelled `radio-group` (or segmented `ui/tabs`). The result count is announced once.

## 7. Ethics review

| # | Item | Answer |
|---|---|---|
| 1 | Intent | **Transparency and trust** in shared money: who changed what. |
| 2 | No deception | Phase 1 says "was edited" without guessing an actor. Phase 2 shows what changed. |
| 3 | Persistence | No numeric nav badge, no push, no "you have unread activity" banners. A quiet dot only on the feed itself. |
| 4 | Credibility | The feed records actions, not verified truths ("Dani recorded a payment", ADR 0014 wording). |
| 5 | Emotion | Neutral verbs only. |
| 6 | Surveillance | The feed **is** surveillance of group actions, which is why it is overt (every member sees the same feed, including their own actions) and supportive (dispute resolution). It records **no reads**: no "seen by", no read receipts, no time-on-page. Retention is bounded. |
| 7 | Vulnerable groups | In a controlling relationship, an edit history could be used to police spending. Mitigation: the summary records money-relevant fields only, never notes or items, and every member sees the same feed, so the record is symmetric. |
| 8 | Unintended outcomes | *Blame culture* ("you deleted it!"): neutral wording and a [details] view that shows the facts. *Storage growth*: the per-group cap. *Deleted content persisting*: whitelisted fields only; scrub decision §11.3. |

Tier 1 for F6a; tier 2 for F6b.

## 8. Risks

| Risk | Mitigation |
|---|---|
| Trigger cost on every write | One insert per row change; `batch_write` of N rows writes N activity rows; measured in the RLS/contract job; acceptable at JustSplit's scale |
| Trigger bug blocks business writes | The trigger never raises. It catches its own exceptions and is tested with failure injection, so a logging failure must not lose an expense. A logging gap is acceptable and visible. ADR 0021 records the trade-off |
| Leaking fields through `summary` | A whitelist and a test that inserts a row with every column set and asserts the summary keys |
| Deleted-row visibility to former members | `member_ids` = old ∪ new is intended. Documented |

## 9. Acceptance criteria

1. F6a: `/activity` lists created and edited entries from cached rows, grouped by day, filterable, with no
   actor on edits.
2. F6b: editing an expense's amount produces one entry "<actor> edited … amount A → B" visible to old ∪ new
   members only. A delete is visible to the row's former members. Anon and non-members see nothing.
3. No authenticated insert, update or delete on `activity` is possible (RLS suite).
4. `summary` never contains notes, images, `items` or split contents (test).
5. Per-group retention caps hold (test with 2,050 inserts).
6. Live updates show "Show N new updates", announced once. axe and invariants pass. `npm run check` is
   green with budgets unchanged.

## 10. Implementation plan (issues)

### F6a. Derived feed: `domain/activity.ts`, `/activity` page, dashboard card
- [ ] Pure `deriveActivity(rows, names, since)`; `ActivityIsland` (`client:only`); nav entry; dashboard
      card; expense-detail History (derived entries only); `/showcase`: `ActivityEntry`
- [ ] Tests: ordering, grouping by local day, edited threshold, filters, "new since" marker
- [ ] Acceptance: §9 item 1

### F6b. ADR 0021 + migration: `activity` table and `log_activity()` triggers (`risk:high`, `tdd-tier:strict`)
- [ ] Table, policy, triggers on the four tables, whitelist summary, retention, Realtime
- [ ] RLS suite; failure-injection test (the logging error does not abort the business write); summary key test
- [ ] Stakeholder Analysis (actor, other members, a removed member, a deleted account)

### F6c. Feed reads `activity` (actor, diffs, deletes); "Show N new updates"
- [ ] Repo + hook over `activity`; F6a's derived source removed or kept as a fallback for pre-F6b rows
- [ ] Acceptance: §9 items 2, 6

## 11. Decisions for the owner

1. **Phase 2 at all**: it amends spec D10 (an audit trigger). Without it, the feed has no actors on
   edits and no deletes.
2. **Retention**: 2,000 per group / 400 days (proposed).
3. **Scrub `actor_id`** on account deletion.
4. **Comments on expenses**: out of scope here. It would be a new user-written table with its own spec, and is a
   natural follow-up that reuses the feed.
