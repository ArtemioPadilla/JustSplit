import { formatActivityTime, type ActivityItem } from '@/domain/activity';
import { formatDate } from '@/domain/formatters';

export interface ActivityEntryProps {
  item: ActivityItem;
  /** Put the day before the time. For a list that is not already grouped under day headings (an expense's History). */
  withDate?: boolean;
}

/**
 * One feed entry (F6a, spec F6 §6): a list item holding ONE sentence and a `<time datetime>`. Goes inside the
 * caller's `<ol>`. A new entry carries a quiet dot plus visually hidden "New", never colour alone. Neutral by
 * design (spec §7): no red or green, no avatar, no "seen by".
 */
export function ActivityEntry({ item, withDate = false }: ActivityEntryProps) {
  const time = formatActivityTime(item.at);
  return (
    <li className="flex items-start justify-between gap-4 py-3">
      <p className="min-w-0 text-sm text-foreground wrap-anywhere">
        {item.isNew && (
          <>
            <span
              aria-hidden="true"
              className="mr-2 inline-block size-2 rounded-full bg-primary align-middle"
            />
            <span className="sr-only">New: </span>
          </>
        )}
        {item.text}
      </p>
      <time dateTime={item.at} className="shrink-0 text-xs text-muted-foreground">
        {withDate ? `${formatDate(item.day)}, ${time}` : time}
      </time>
    </li>
  );
}
