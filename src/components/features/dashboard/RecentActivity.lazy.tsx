import * as React from 'react';
import { useStore } from '@nanostores/react';
import { ActivityEntry } from '@/components/features/activity/ActivityEntry';
import { useActivityFeed } from '@/components/features/activity/useActivityFeed';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { deriveActivity } from '@/domain/activity';
import { withBase } from '@/lib/href';
import { $user } from '@/stores/auth';

const RECENT_ACTIVITY_LIMIT = 5;

/**
 * The dashboard's "Recent activity" card (F6a, spec F6 §3): the latest 5 derived entries and a link to `/activity`.
 * It sits beside the existing widgets and replaces none. It is its OWN chunk (`React.lazy` in `DashboardIsland`),
 * so the `/` page's static-JS budget does not move, and it owns its reads. While loading, or if a read failed, it
 * renders nothing: the dashboard has its own loading and error states and this card is secondary. No "new" marker
 * here: that belongs to the feed page, so the dashboard never nags (spec §7 item 3).
 */
export default function RecentActivity() {
  const user = useStore($user);
  const uid = user?.uid;
  const feed = useActivityFeed(uid);
  const [now] = React.useState(() => new Date());
  const items = React.useMemo(
    () =>
      deriveActivity(feed.rows, feed.names, { now, viewerId: uid }).slice(0, RECENT_ACTIVITY_LIMIT),
    [feed.rows, feed.names, now, uid],
  );

  if (feed.isError || !feed.ready) return null;

  return (
    <Card>
      <CardHeader className="pb-2">
        <h2 className="text-sm font-medium text-muted-foreground">Recent activity</h2>
      </CardHeader>
      <CardContent>
        {items.length === 0 ? (
          <EmptyState
            title="No activity yet"
            description="Changes to the expenses, payments and events you share will show up here."
          />
        ) : (
          <>
            <ol className="divide-y divide-border">
              {items.map((item) => (
                <ActivityEntry key={item.id} item={item} />
              ))}
            </ol>
            <a
              href={withBase('/activity')}
              className="mt-3 inline-block text-sm underline underline-offset-2"
            >
              See all activity
            </a>
          </>
        )}
      </CardContent>
    </Card>
  );
}
