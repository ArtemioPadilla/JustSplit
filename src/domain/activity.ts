import type { Event } from '@/schemas/event';
import type { Expense } from '@/schemas/expense';
import type { ExpenseGroup } from '@/schemas/group';
import type { Settlement } from '@/schemas/settlement';
import { amountText } from './currency';
import { formatCalendarDate } from './dates';
import { formatDate } from './formatters';

/**
 * The derived activity feed (F6a, spec F6 §4.1): a pure function over rows the viewer can already read, with no
 * schema change and no write. Each row yields a "created" entry (`createdAt`, `createdBy`) and, when `updatedAt`
 * is MORE than a minute after `createdAt`, an "edited" entry. Rows do not record WHO edited, so an edit has no
 * actor and says so ("Dinner was edited"); a delete leaves nothing behind, so it never appears. Both limits are
 * honest by design (spec §7 item 2) and are lifted only by F6b's audit table.
 *
 * Wording is neutral (spec §7 item 5) and follows ADR 0014: a settlement is "recorded", never "paid".
 */

export type ActivityEntity = 'expense' | 'settlement' | 'event' | 'group';
export type ActivityAction = 'created' | 'edited';
export type ActivityFilter = 'all' | 'groups' | 'events' | 'payments';

export const ACTIVITY_FILTERS: ReadonlyArray<{ value: ActivityFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'groups', label: 'Groups' },
  { value: 'events', label: 'Events' },
  { value: 'payments', label: 'Payments' },
];

/** A group or an event the feed is narrowed to. */
export interface ActivityScope {
  kind: 'group' | 'event';
  id: string;
}

export interface ActivityRows {
  expenses?: readonly Expense[];
  settlements?: readonly Settlement[];
  events?: readonly Event[];
  groups?: readonly ExpenseGroup[];
}

export interface ActivityOptions {
  /** Used for the "Today" / "Yesterday" day labels. */
  now: Date;
  /** The device's last-seen marker (ISO). Entries strictly after it are new; absent or unreadable marks none. */
  since?: string | null;
  /** The signed-in user: rendered as "you" / "You" instead of a name. */
  viewerId?: string;
}

export interface ActivityItem {
  /** Stable per entry: `<entity>:<row id>:<action>`. */
  id: string;
  entity: ActivityEntity;
  entityId: string;
  action: ActivityAction;
  /** ISO timestamp of the entry. */
  at: string;
  /** The LOCAL calendar day (`YYYY-MM-DD`) the entry falls on. */
  day: string;
  dayLabel: string;
  /** Null on an edit: the row does not say who changed it. */
  actorId: string | null;
  actor: string | null;
  /** One sentence, without the time: the time is its own `<time>` element. */
  text: string;
  groupId: string | null;
  eventId: string | null;
  isNew: boolean;
}

export interface ActivityDay {
  day: string;
  label: string;
  items: ActivityItem[];
}

/** An edit counts only past this gap, so the write that follows an insert (triggers, retries) is not "an edit". */
const EDIT_THRESHOLD_MS = 60_000;

const timeOf = (iso: string | undefined | null): number => (iso ? Date.parse(iso) : Number.NaN);

/** `2:02 PM`: the entry's time of day, in the device's own zone. */
export function formatActivityTime(value: string | number | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

function dayLabel(day: string, now: Date): string {
  const today = formatCalendarDate(now);
  if (day === today) return 'Today';
  const yesterday = formatCalendarDate(
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1),
  );
  if (day === yesterday) return 'Yesterday';
  return formatDate(day);
}

function money(amount: number, currency: string): string {
  return `${amountText(amount, currency)} ${currency}`;
}

export function deriveActivity(
  rows: ActivityRows,
  names: Readonly<Record<string, string>>,
  options: ActivityOptions,
): ActivityItem[] {
  const { now, viewerId } = options;
  const since = timeOf(options.since);
  const groupNames = new Map((rows.groups ?? []).map((g) => [g.id, g.name]));
  const eventNames = new Map((rows.events ?? []).map((e) => [e.id, e.name]));

  /** A name, "you" for the viewer, "Someone" for a uid nobody can resolve (never the raw id). */
  const who = (uid: string, capital: boolean): string => {
    if (viewerId !== undefined && uid === viewerId) return capital ? 'You' : 'you';
    return names[uid] ?? 'Someone';
  };

  /** The container an expense or payment belongs to: its event, else its group. */
  const whereOf = (groupId: string | null, eventId: string | null): string | null =>
    (eventId ? eventNames.get(eventId) : undefined) ??
    (groupId ? groupNames.get(groupId) : undefined) ??
    null;

  const items: ActivityItem[] = [];

  function push(
    entity: ActivityEntity,
    entityId: string,
    action: ActivityAction,
    at: string,
    actorId: string | null,
    scope: { groupId: string | null; eventId: string | null },
    sentence: (actor: string | null) => string,
  ) {
    const time = timeOf(at);
    if (Number.isNaN(time)) return;
    const day = formatCalendarDate(new Date(time));
    items.push({
      id: `${entity}:${entityId}:${action}`,
      entity,
      entityId,
      action,
      at,
      day,
      dayLabel: dayLabel(day, now),
      actorId,
      actor: actorId === null ? null : who(actorId, true),
      text: sentence(actorId === null ? null : who(actorId, true)),
      groupId: scope.groupId,
      eventId: scope.eventId,
      isNew: !Number.isNaN(since) && time > since,
    });
  }

  /** The edited entry's timestamp, or null when the row was not meaningfully edited. */
  const editedAt = (createdAt: string, updatedAt: string | undefined): string | null => {
    const created = timeOf(createdAt);
    const updated = timeOf(updatedAt);
    if (Number.isNaN(created) || Number.isNaN(updated)) return null;
    return updated - created > EDIT_THRESHOLD_MS ? (updatedAt as string) : null;
  };

  const withWhere = (parts: string[], where: string | null) =>
    (where ? [...parts, where] : parts).join(' · ');

  for (const expense of rows.expenses ?? []) {
    const scope = { groupId: expense.groupId ?? null, eventId: expense.eventId ?? null };
    const where = whereOf(scope.groupId, scope.eventId);
    const amount = money(expense.amount, expense.currency);
    push('expense', expense.id, 'created', expense.createdAt, expense.createdBy, scope, (actor) =>
      withWhere([`${actor} added ${expense.description}`, amount], where),
    );
    const edited = editedAt(expense.createdAt, expense.updatedAt);
    if (edited)
      push('expense', expense.id, 'edited', edited, null, scope, () =>
        withWhere([`${expense.description} was edited`, amount], where),
      );
  }

  for (const settlement of rows.settlements ?? []) {
    const scope = { groupId: settlement.groupId ?? null, eventId: settlement.eventId ?? null };
    const where = whereOf(scope.groupId, scope.eventId);
    const route = `${who(settlement.fromUserId, false)} → ${who(settlement.toUserId, false)}`;
    const amount = money(settlement.amount, settlement.currency);
    push(
      'settlement',
      settlement.id,
      'created',
      settlement.createdAt,
      settlement.createdBy,
      scope,
      (actor) => withWhere([`${actor} recorded a payment`, route, amount], where),
    );
    const edited = editedAt(settlement.createdAt, settlement.updatedAt);
    if (edited)
      push('settlement', settlement.id, 'edited', edited, null, scope, () =>
        withWhere(['A payment was edited', route, amount], where),
      );
  }

  for (const event of rows.events ?? []) {
    const scope = { groupId: event.groupId ?? null, eventId: event.id };
    push(
      'event',
      event.id,
      'created',
      event.createdAt,
      event.createdBy,
      scope,
      (actor) => `${actor} created the event ${event.name}`,
    );
    const edited = editedAt(event.createdAt, event.updatedAt);
    if (edited)
      push(
        'event',
        event.id,
        'edited',
        edited,
        null,
        scope,
        () => `The event ${event.name} was edited`,
      );
  }

  for (const group of rows.groups ?? []) {
    const scope = { groupId: group.id, eventId: null };
    push(
      'group',
      group.id,
      'created',
      group.createdAt,
      group.createdBy,
      scope,
      (actor) => `${actor} created the group ${group.name}`,
    );
    const edited = editedAt(group.createdAt, group.updatedAt);
    if (edited)
      push(
        'group',
        group.id,
        'edited',
        edited,
        null,
        scope,
        () => `The group ${group.name} was edited`,
      );
  }

  // Newest first; the id breaks ties so the order is stable between renders.
  return items.sort((a, b) => timeOf(b.at) - timeOf(a.at) || a.id.localeCompare(b.id));
}

/**
 * The feed's filter and scope. "Groups" and "Events" mean "happened inside one": the group or event row itself,
 * and every expense or payment filed under one. "Payments" is the settlements. A scope keeps the container and
 * what is inside it.
 */
export function filterActivity(
  items: readonly ActivityItem[],
  filter: ActivityFilter,
  scope?: ActivityScope | null,
): ActivityItem[] {
  return items.filter((item) => {
    if (filter === 'groups' && item.groupId === null) return false;
    if (filter === 'events' && item.eventId === null) return false;
    if (filter === 'payments' && item.entity !== 'settlement') return false;
    if (scope?.kind === 'group' && item.groupId !== scope.id) return false;
    if (scope?.kind === 'event' && item.eventId !== scope.id) return false;
    return true;
  });
}

/** Consecutive entries on the same LOCAL calendar day; the input is already newest first. */
export function groupActivityByDay(items: readonly ActivityItem[]): ActivityDay[] {
  const days: ActivityDay[] = [];
  for (const item of items) {
    const last = days[days.length - 1];
    if (last && last.day === item.day) last.items.push(item);
    else days.push({ day: item.day, label: item.dayLabel, items: [item] });
  }
  return days;
}
