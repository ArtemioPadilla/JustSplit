import * as React from 'react';
import { useStore } from '@nanostores/react';
import { ActivityEntry } from '@/components/features/activity/ActivityEntry';
import { useActivityFeed } from '@/components/features/activity/useActivityFeed';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/error-state';
import { Skeleton } from '@/components/ui/skeleton';
import {
  ACTIVITY_FILTERS,
  deriveActivity,
  filterActivity,
  formatActivityTime,
  groupActivityByDay,
  type ActivityFilter,
  type ActivityItem,
  type ActivityScope,
} from '@/domain/activity';
import { markActivitySeen, readActivityLastSeen } from '@/lib/activity-seen';
import { useCanWrite } from '@/lib/use-can-write';
import { $user } from '@/stores/auth';
import AuthGate from './AuthGate';
import AuthIsland from './AuthIsland';
import ErrorBoundary from './ErrorBoundary';
import SlowLoadHint from './SlowLoadHint';
import StaleDataNotice from './StaleDataNotice';

const SELECT_CLASS =
  'h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring';

const RETRY_HINT =
  'Please try again in a moment. If this keeps happening, you can report it with the "Report an issue" button.';

const ALL_SCOPE = 'all';

function parseScope(value: string): ActivityScope | null {
  if (value.startsWith('group:')) return { kind: 'group', id: value.slice('group:'.length) };
  if (value.startsWith('event:')) return { kind: 'event', id: value.slice('event:'.length) };
  return null;
}

/**
 * `/activity`'s route island (F6a, spec F6 §3): who added or changed what, newest first, by day.
 * `ErrorBoundary > AuthIsland > AuthGate > Content`, the same composition as the other route islands; the `<h1>`
 * lives outside the gated subtree so axe's `page-has-heading-one` passes in every auth state.
 *
 * A pure read over rows the viewer can already see (`useActivityFeed`): no write, no new query, no schema. The feed
 * is DERIVED, so an edit has no actor and a delete does not appear (spec §4.1); F6b lifts both. Quiet by design
 * (spec §7): no numeric badge, no push, no read receipts. Rows that arrive while the page is open wait behind one
 * "Show N new updates" button, announced once, so the list never moves under a screen-reader cursor (spec §6).
 */
export default function ActivityIsland() {
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-10">
      <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">
        Activity
      </h1>
      <ErrorBoundary name="ActivityIsland">
        <AuthIsland>
          <AuthGate>
            <ActivityContent />
          </AuthGate>
        </AuthIsland>
      </ErrorBoundary>
    </div>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function ActivityContent() {
  const user = useStore($user);
  const uid = user?.uid ?? '';
  const feed = useActivityFeed(uid || undefined);
  const write = useCanWrite();

  const [filter, setFilter] = React.useState<ActivityFilter>('all');
  const [scopeValue, setScopeValue] = React.useState(ALL_SCOPE);
  // Fixed for the visit: "new" is measured against the marker as it was when the page opened, then the marker moves.
  const [now] = React.useState(() => new Date());
  const [since] = React.useState(() => (uid ? readActivityLastSeen(uid) : null));

  const all = React.useMemo(
    () => deriveActivity(feed.rows, feed.names, { now, since, viewerId: uid }),
    [feed.rows, feed.names, now, since, uid],
  );

  // The entries on screen: id -> time at the moment they were last revealed. Rows that arrive later are NOT in it
  // until the person asks for them.
  const [shown, setShown] = React.useState<Map<string, string> | null>(null);
  if (shown === null && feed.ready) setShown(new Map(all.map((item) => [item.id, item.at])));

  const markSeen = React.useCallback(
    (items: readonly ActivityItem[]) => {
      if (!uid) return;
      // Never behind the newest entry, so a server clock ahead of this device cannot leave it "new" next time.
      const newest = items.reduce((max, item) => Math.max(max, Date.parse(item.at)), 0);
      markActivitySeen(uid, new Date(Math.max(Date.now(), newest)));
    },
    [uid],
  );
  const markedRef = React.useRef(false);
  React.useEffect(() => {
    if (!feed.ready || markedRef.current) return;
    markedRef.current = true;
    markSeen(all);
  }, [feed.ready, all, markSeen]);

  // A scope whose group or event is gone (deleted, left) quietly reads as "everything".
  const scope = React.useMemo<ActivityScope | null>(() => {
    const parsed = parseScope(scopeValue);
    if (!parsed) return null;
    const list = parsed.kind === 'group' ? feed.rows.groups : feed.rows.events;
    return list?.some((row) => row.id === parsed.id) ? parsed : null;
  }, [scopeValue, feed.rows]);

  const filtered = React.useMemo(() => filterActivity(all, filter, scope), [all, filter, scope]);
  const visible = React.useMemo(
    () => (shown ? filtered.filter((item) => shown.has(item.id)) : []),
    [filtered, shown],
  );
  const pending = React.useMemo(
    () => (shown ? filtered.filter((item) => shown.get(item.id) !== item.at) : []),
    [filtered, shown],
  );
  const days = React.useMemo(() => groupActivityByDay(visible), [visible]);
  const firstNewId = visible.find((item) => item.isNew)?.id;

  function reveal() {
    setShown(new Map(all.map((item) => [item.id, item.at])));
    markSeen(all);
  }

  if (feed.isError) {
    return (
      <ErrorState
        title="Something went wrong loading your activity"
        hint={RETRY_HINT}
        action={
          <Button
            type="button"
            disabled={feed.isRetrying}
            aria-busy={feed.isRetrying}
            onClick={feed.refetch}
          >
            Retry
          </Button>
        }
      />
    );
  }

  if (!feed.ready || shown === null) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-48 w-full" />
        <SlowLoadHint />
      </div>
    );
  }

  const offline = !write.canWrite;

  return (
    <div className="flex flex-col gap-6">
      {feed.isStale && <StaleDataNotice />}
      {offline && (
        <p className="text-sm text-muted-foreground">
          {feed.updatedAt !== null
            ? `Showing saved activity as of ${formatActivityTime(feed.updatedAt)}.`
            : 'Showing saved activity.'}
        </p>
      )}

      {all.length === 0 ? (
        <EmptyState
          title="No activity yet"
          description="Expenses, payments, events and groups you share will show up here."
        />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <span id="activity-filter-label" className="text-sm font-medium text-foreground">
                Show
              </span>
              <div
                role="radiogroup"
                aria-labelledby="activity-filter-label"
                className="flex flex-wrap gap-2"
              >
                {ACTIVITY_FILTERS.map(({ value, label }) => (
                  <label key={value} className="cursor-pointer">
                    <input
                      type="radio"
                      name="activity-filter"
                      value={value}
                      checked={filter === value}
                      onChange={() => setFilter(value)}
                      className="peer sr-only"
                    />
                    <span className="inline-flex h-9 items-center rounded-md border border-input px-3 text-sm text-foreground peer-checked:border-primary peer-checked:bg-primary peer-checked:text-primary-foreground peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring">
                      {label}
                    </span>
                  </label>
                ))}
              </div>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="activity-scope" className="text-sm font-medium text-foreground">
                Scope
              </label>
              <select
                id="activity-scope"
                className={SELECT_CLASS}
                value={scopeValue}
                onChange={(event) => setScopeValue(event.target.value)}
              >
                <option value={ALL_SCOPE}>All groups and events</option>
                {(feed.rows.groups ?? []).map((group) => (
                  <option key={`group:${group.id}`} value={`group:${group.id}`}>
                    {group.name}
                  </option>
                ))}
                {(feed.rows.events ?? []).map((event) => (
                  <option key={`event:${event.id}`} value={`event:${event.id}`}>
                    {event.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Always mounted, text only while rows wait: the sentence is constant, so a second arrival changes the
              button below and is never announced again. The button itself is outside any live region. */}
          <p role="status" aria-live="polite" className="sr-only">
            {pending.length > 0 ? 'New updates are available.' : ''}
          </p>
          {pending.length > 0 && (
            <div>
              <Button type="button" variant="outline" size="sm" onClick={reveal}>
                {`Show ${plural(pending.length, 'new update', 'new updates')}`}
              </Button>
            </div>
          )}

          <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
            {plural(visible.length, 'update', 'updates')}
          </p>

          {days.length === 0 ? (
            <EmptyState
              title="Nothing matches these filters"
              description="Try All, or another group or event."
            />
          ) : (
            days.map((day) => (
              <section key={day.day} aria-labelledby={`activity-day-${day.day}`}>
                <h2
                  id={`activity-day-${day.day}`}
                  className="text-sm font-medium text-muted-foreground"
                >
                  {day.label}
                </h2>
                <ol className="divide-y divide-border">
                  {day.items.map((item) => (
                    <React.Fragment key={item.id}>
                      {item.id === firstNewId && (
                        <li className="flex items-center gap-3 py-2 text-xs font-medium text-foreground">
                          <span>New</span>
                          <span aria-hidden="true" className="h-px flex-1 bg-border" />
                        </li>
                      )}
                      <ActivityEntry item={item} />
                    </React.Fragment>
                  ))}
                </ol>
              </section>
            ))
          )}
        </>
      )}
    </div>
  );
}
