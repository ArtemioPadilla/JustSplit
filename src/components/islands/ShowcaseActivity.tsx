import { ActivityEntry } from '@/components/features/activity/ActivityEntry';
import type { ActivityItem } from '@/domain/activity';
import ErrorBoundary from './ErrorBoundary';

// Obviously fictional fixtures (CLAUDE.md quality bar). Built by hand, not through `deriveActivity`, so the
// showcase's static graph carries only the entry component. Timestamps are fixed; the times shown follow the
// reader's own zone, as on the real page.
function entry(
  over: Pick<ActivityItem, 'id' | 'at' | 'text'> & Partial<ActivityItem>,
): ActivityItem {
  return {
    entity: 'expense',
    entityId: over.id,
    action: 'created',
    day: over.at.slice(0, 10),
    dayLabel: '',
    actorId: null,
    actor: null,
    groupId: null,
    eventId: null,
    isNew: false,
    ...over,
  };
}

const FIXTURES: ActivityItem[] = [
  entry({
    id: 'a',
    at: '2026-11-15T14:02:00.000Z',
    text: 'Beto added Taxi · 24.00 EUR · Lisbon trip',
    isNew: true,
  }),
  entry({
    id: 'b',
    at: '2026-11-15T13:40:00.000Z',
    action: 'edited',
    text: 'Dinner was edited · 84.00 EUR · Lisbon trip',
  }),
  entry({
    id: 'c',
    at: '2026-11-15T09:15:00.000Z',
    entity: 'settlement',
    text: 'Dani recorded a payment · Dani → you · 47.25 EUR',
  }),
  entry({
    id: 'd',
    at: '2026-11-14T20:00:00.000Z',
    text: 'Carla added Ramen · 1500 JPY · Tokyo',
  }),
];

/**
 * /showcase-only wrapper (F6a): the activity entry in its three flavours (new, edited with no actor, a recorded
 * payment) and a zero-decimal currency, as one `<ol>` the way the feed and the dashboard card render it.
 */
export default function ShowcaseActivity() {
  return (
    <ErrorBoundary name="ShowcaseActivity">
      <ol className="divide-y divide-border">
        {FIXTURES.map((item) => (
          <ActivityEntry key={item.id} item={item} />
        ))}
      </ol>
    </ErrorBoundary>
  );
}
