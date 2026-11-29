# F9 — Spending insights: "what did this cost me?" — Design spec

**Status:** proposed (2026-11-29) · **Owner:** @ArtemioPadilla · **Roadmap:** `docs/planning/2026-12-feature-roadmap.md` (rank **9 of 9**) · **Track:** F (issue ids `F9a`…) · **Builds on:** B8a charts, issue D8 taxonomy

> Design only; no application code changed. **No schema or RLS change.** Every number is computed
> on the device from rows the viewer can already read.

## 1. Problem and evidence

The dashboard (B8b) shows **monthly totals** and a **category distribution** of expenses the viewer
is involved in. Those are totals of whole expenses, so a 600 hotel split four ways counts as 600 in "my"
chart. People actually want **"what did this trip or this month cost *me*?"**: their share. They also want
it per group (a household's monthly cost) and per trip (cost per day, per person).

- **Original product docs.** The feature matrix lists "Expense Categories: deeper insights into consumption habits" and
  "Enhance dashboard information". Functional requirements §Reporting asks for period summaries.
- **Competitors** (roadmap §2). Splitwise Pro: charts by category and over time, which reviewers call "not very
  useful". Settle Up Premium: by category and by member. Tricount: removed its statistics and now says
  they are "planned". Splid: totals only. **Charts are usually paywalled and shallow.** A clear "your share"
  number is the gap.

## 2. User stories

1. As a **trip member**, I want "This trip cost me 412.30 EUR (my share), 58.90 per day", next to the
   group total.
2. As a **couple**, I want our household's monthly cost and my share of it, by category, compared with
   the previous month **as numbers**, without judgement.
3. As **anyone**, I want my share by category over a chosen period across all groups.
4. As a **project** member, I want the total per category and per payer to check reimbursements.
5. As a **privacy-minded** member, I don't want the app comparing me with other members.

## 3. UX flow

- **`/insights`** (new route, one island, charts lazy as in B8a): a period picker (This month, Last month,
  Last 3 months, This year, Custom), a scope picker (All, a group, an event or trip), and a measure toggle
  **My share** (default) / **Total spent**.
  - Headline: "My share: 812.40 EUR · Total spent in these groups: 2,960.00 EUR".
  - Category bars (horizontal, sorted) for the chosen measure.
  - Trend: monthly bars, my share, 12 months max.
  - **For trips**: per-day spend line, "cost per person per day" (total ÷ members ÷ days).
  - **For groups with a total measure**: "Paid by" bars (who fronted money). Totals of payments are already visible to
    every member on the expense list. There is no per-member "share" or "consumption" ranking (§7).
- Event (trip) detail and group detail get a compact **"Your share"** stat beside their total.
- Every chart has a **"Show as table"** toggle, and the table is the accessible source of truth.

## 4. Data model and RLS

None. `src/domain/insights.ts` computes from the TanStack Query cache:
- `myShare(expense, uid)` = the viewer's `splits[].amount` (0 when not in splits), converted with the B16
  rate cache. With F8, unaffected (shares are consumption, payers are funding).
- Settlements are excluded from spending (they are transfers, ADR 0014) and stated as such in a caption.
- Multi-currency: converted to the viewer's preferred currency at cached rates, with an "as of" caption, and
  "n expenses without a rate" listed rather than guessed (the B16 pattern). Since B21d (ADR 0021)
  `useDisplayConversion().convert` returns the raw amount for a currency with no rate and lists it in
  `unavailable`; `insights.fromDisplayConversion()` turns those into "no rate", so they are never summed at a
  silent 1:1. Displayed amounts use `formatCurrency` (the currency's decimals, ADR 0020).
- **Partial visibility** (spec D9): totals are over rows shared with the viewer, and the caption says
  "Expenses shared with you."

RLS impact: none. The insight surface cannot reveal anything the expense list does not already show.

## 5. Offline behaviour

A read: works from the cache, with an "as of" caption when stale. No writes.

## 6. Accessibility

- Every chart is paired with a data table (visible toggle). Charts carry `role="img"` with a text summary
  ("Food is your largest category: 34 %").
- Colours from `--chart-1…5` are never the only encoding: bars are labelled with value and category in text.
- Period and scope pickers are labelled. Changing them announces the new headline once (polite).
- 375px: bars stack vertically and tables scroll inside a labelled region (`tabindex="0"`), so the page itself
  never scrolls horizontally (the `test:live` overflow check).
- `prefers-reduced-motion`: no chart animation.

## 7. Ethics review

| # | Item | Answer |
|---|---|---|
| 1 | Intent | Help people **understand** what shared life costs them. Informational only. |
| 2 | No deception | "My share" is defined on screen. Conversions are captioned. Partial visibility is stated. |
| 3 | Persistence | No weekly digests, no "you spent more than last month!" pushes, no streaks. |
| 4 | Credibility | No "AI insights" and no predictions. Sums only. |
| 5 | Emotion | No red/green judgement on month-over-month changes: neutral "+12 % vs last month" text in the foreground colour. No "overspending" or "great job". |
| 6 | Surveillance | No per-member consumption ranking or comparison. Who paid (funding) is already visible on each expense. Who consumed more is not aggregated. Computation stays on device, with no analytics. |
| 7 | Vulnerable groups | Spending data can fuel control within couples. The symmetric view (each member sees the same totals and their own share; nobody gets a per-person consumption leaderboard) avoids handing one partner a "who spends more" weapon. Anxious users get neutral language. |
| 8 | Unintended outcomes | *Shaming via comparison*: designed out (no member comparison). *Misreading totals as share*: My share is the default measure, clearly labelled. |

Tier 1.

## 8. Risks

| Risk | Mitigation |
|---|---|
| Page-size budgets (charts) | Reuse the B8a lazy Recharts chunk; new page entry in `performance-budgets.json` set by measurement, never raised later |
| Overlap with issue D8 (taxonomy) | Works with the five-key stub; gains the 16-key taxonomy when D8 lands |
| Large histories | Computation memoised per (scope, period); 12-month cap on trends |

## 9. Acceptance criteria

1. For the trip fixture, "My share" equals the sum of the viewer's `splits[].amount`, converted, and the
   per-day figure uses the event's dates.
2. Settlements never count as spending.
3. Every chart has a working table view with identical numbers.
4. No surface ranks or compares members' consumption (a test asserts no member-share aggregation is exported from
   `insights.ts`; review checklist item).
5. Offline: renders from the cache with "as of".
6. axe, overflow and invariants pass. `check:budgets` is green, with the new page's budget set from measurement.

## 10. Implementation plan (issues)

### F9a. Domain: `insights.ts` (`tdd-tier:strict`)
- [ ] `myShare`, `shareByCategory`, `monthlyShare`, `tripDaily`, `paidByTotals`; conversion with the missing-rate
      list; tests on the multi-currency and partial-visibility fixtures

### F9b. `/insights` page, detail-page "Your share" stats
- [ ] `InsightsIsland` (`client:only`), pickers, chart/table toggles, nav entry; event and group stats;
      `/showcase`: `ShareStat`, `CategoryBars`
- [ ] Acceptance: §9

## 11. Decisions for the owner

1. **Include "Paid by" totals** per group (funding view)? It is already visible row by row. Proposed yes, for projects
   and trips only.
2. Route name: `/insights` vs a dashboard tab.
