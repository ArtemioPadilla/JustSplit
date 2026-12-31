import type { RouteName } from '@/lib/app-routes';
import { SITE } from '@/lib/site-meta';

/**
 * Document titles of the 404 shell's client-only routes (B21j, WCAG 2.4.2). The
 * shell is one static HTML file, so its prerendered title cannot tell
 * /groups/x from /expenses/y; the router sets this one on every navigation.
 * One separator across the site: " · ".
 */
const TITLES: Record<RouteName, string> = {
  'expense-detail': 'Expense',
  'expense-edit': 'Edit expense',
  'event-detail': 'Event',
  'event-edit': 'Edit event',
  'group-detail': 'Group',
  'friend-detail': 'Friend',
  'not-found': 'Page not found',
};

export function routeTitle(name: RouteName): string {
  return `${TITLES[name]} · ${SITE.name}`;
}
