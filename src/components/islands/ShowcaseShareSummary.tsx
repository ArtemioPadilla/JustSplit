import { ShareSummaryDialog } from '@/components/features/settlements/ShareSummaryDialog';
import ErrorBoundary from './ErrorBoundary';

/**
 * /showcase-only wrapper (F1b): mount-site wiring over fictional fixture data, no logic of its
 * own. The dialog's behaviour is covered by `ShareSummaryDialog.test.tsx`. A fixed `dataUpdatedAt`
 * and `stale` keep the preview deterministic; the page has no signed-in user and no query.
 */
const NAMES = { u1: 'Ana', u2: 'Beto', u3: 'Carla' };

export default function ShowcaseShareSummary() {
  return (
    <ErrorBoundary name="ShowcaseShareSummary">
      <ShareSummaryDialog
        kind="scope"
        scopeKey="showcase"
        title="Lisbon trip"
        viewerId="u1"
        names={NAMES}
        currency="EUR"
        dataUpdatedAt={Date.UTC(2026, 10, 29, 12, 0)}
        stale={false}
        triggerLabel="Share summary"
        figures={{
          total: 1240,
          expenseCount: 18,
          suggestions: [
            { fromUser: 'u2', toUser: 'u1', amount: 112.5 },
            { fromUser: 'u3', toUser: 'u1', amount: 47.25 },
          ],
          balances: { u1: 159.75, u2: -112.5, u3: -47.25 },
          expenses: [
            { description: 'Dinner at the harbour', amount: 90, currency: 'EUR', paidBy: 'u1' },
            { description: 'Tram passes', amount: 36, currency: 'EUR', paidBy: 'u2' },
          ],
        }}
      />
    </ErrorBoundary>
  );
}
