import * as React from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { useStore } from '@nanostores/react';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/ui/error-state';
import { DatePicker } from '@/components/ui/date-picker';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { CurrencySelector } from '@/components/features/currency/CurrencySelector';
import { OfflineWriteNotice } from '@/components/features/OfflineWriteNotice';
import { ReceiptImage } from '@/components/features/ReceiptImage';
import { LEGACY_CATEGORY_KEYS, type LegacyCategoryKey } from '@/domain/categories';
import { formatCalendarDate, parseCalendarDate } from '@/domain/dates';
import {
  resolveEventParticipants,
  resolveMemberIds,
  violatesAddedMembersRule,
} from '@/domain/expenseParticipants';
import { acceptedFriendIds as computeAcceptedFriendIds } from '@/domain/friends';
import { diffExpensePatch } from '@/domain/expenseDiff';
import { buildSplits, validateSplit } from '@/domain/expenseSplitter';
import { useAddReceipts } from '@/lib/data/hooks/useAddReceipts';
import { useCreateExpenseWithReceipts } from '@/lib/data/hooks/useCreateExpenseWithReceipts';
import { useEvent } from '@/lib/data/hooks/useEvent';
import { useFriends } from '@/lib/data/hooks/useFriends';
import { useGroup } from '@/lib/data/hooks/useGroup';
import { useProfiles } from '@/lib/data/hooks/useProfiles';
import { useRemoveReceipt } from '@/lib/data/hooks/useRemoveReceipt';
import { useUpdateExpense } from '@/lib/data/hooks/useUpdateExpense';
import * as expensesRepo from '@/lib/data/repos/expenses';
import { withBase } from '@/lib/href';
import { refuseIfOffline, writeErrorMessage } from '@/lib/offline-write';
import { useCanWrite } from '@/lib/use-can-write';
import { cn } from '@/lib/utils';
import type { CreateExpenseInput, Expense } from '@/schemas/expense';
import { ExpenseFormValuesSchema, type ExpenseFormValues } from '@/schemas/expense-form';
import { $user } from '@/stores/auth';
import { notifyError, notifySuccess } from '@/stores/notifications';
import { $preferredCurrency } from '@/stores/preferences';
import { ExpenseSplitter } from './ExpenseSplitter';
import { ParticipantPicker, type Candidate } from './ParticipantPicker';
import { ReceiptUploader } from './ReceiptUploader';
import { ITEMIZED_MISMATCH_ID, type ItemizedResult } from './itemized-shared';

// The By item editor and the itemize maths load when the method is first chosen (F5b): most expenses are split
// equally, and `/expenses/new` keeps its budget. `src/tests/lazy-boundaries.test.ts` pins this stays an import().
const ItemizedSplitEditor = React.lazy(() =>
  import('./ItemizedSplitEditor').then((m) => ({ default: m.ItemizedSplitEditor })),
);

const CATEGORY_LABELS: Record<LegacyCategoryKey, string> = {
  food: 'Food',
  transportation: 'Transportation',
  accommodation: 'Accommodation',
  entertainment: 'Entertainment',
  other: 'Other',
};

export interface ExpenseFormProps {
  mode: 'create' | 'edit';
  /** Required for `mode="edit"`. */
  expense?: Expense;
}

function namesFrom(
  rows: { id: string; name: string | null }[] | undefined,
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const row of rows ?? []) map[row.id] = row.name ?? 'Unknown';
  return map;
}

/** Reads `?group=`/`?event=`/`?friend=` once — this form only reacts to the URL it was mounted with (create mode only, spec: no history-driven re-resolution). */
function readCreateParams(mode: ExpenseFormProps['mode']): {
  group?: string;
  event?: string;
  friend?: string;
} {
  if (mode !== 'create' || typeof window === 'undefined') return {};
  const params = new URLSearchParams(window.location.search);
  return {
    group: params.get('group') ?? undefined,
    event: params.get('event') ?? undefined,
    friend: params.get('friend') ?? undefined,
  };
}

/**
 * The expense form, shared between `/expenses/new` and `/expenses/edit/<id>`
 * (plan B10, risk:high — writes expenses and uploads receipts through
 * `src/lib/data/`). See `docs/decisions/0005-supabase-storage-images.md`'s
 * plan-B10 amendment for the write-ordering rationale this component relies
 * on but does not itself re-implement (that lives in `repos/expenses.ts`).
 */
export function ExpenseForm({ mode, expense }: ExpenseFormProps) {
  const user = useStore($user);
  const preferredCurrency = useStore($preferredCurrency);
  const uid = user?.uid;

  const params = React.useMemo(() => readCreateParams(mode), [mode]);
  const contextGroupId = mode === 'create' ? params.group : (expense?.groupId ?? undefined);
  const contextEventId = mode === 'create' ? params.event : (expense?.eventId ?? undefined);

  const groupQuery = useGroup(contextGroupId ?? undefined);
  const eventQuery = useEvent(contextEventId ?? undefined);
  // A SEPARATE query from `groupQuery` above: when `?event=` resolves to an
  // event that belongs to a group, that group is generally NOT the same one
  // `?group=`/edit's own `contextGroupId` would resolve (there is no
  // `?group=` param in the event case at all). It decides whether the event
  // expense can ALSO be a group expense (ADR 0013: only when the caller can
  // see the group and every event member is in it); `event_id` itself needs
  // no group at all.
  const eventGroupQuery = useGroup(eventQuery.data?.groupId ?? undefined);
  const friendsQuery = useFriends(uid);

  // Plan B13: the "other user in a 2-person `users[]`" logic now lives in
  // one pure helper (`domain/friends.ts`), shared with the friends islands
  // — this memo is just the wiring (uid guard + useFriends' data shape).
  const acceptedFriendIds = React.useMemo(() => {
    if (!friendsQuery.data || !uid) return [];
    return computeAcceptedFriendIds(friendsQuery.data, uid);
  }, [friendsQuery.data, uid]);

  const fallbackCandidateIds = React.useMemo(
    () => (uid ? Array.from(new Set([uid, ...acceptedFriendIds])) : []),
    [uid, acceptedFriendIds],
  );

  interface ResolvedContext {
    candidateIds: string[];
    currency?: string;
    groupId?: string;
    /** The resolved group's OWN memberIds (spec: `memberIds` = the group's memberIds, `?group=` and a group-backed `?event=` alike) — kept separate from `candidateIds` so a `?group=`/event-group intersection fallback doesn't have to be reverse-engineered at submit time. */
    groupMemberIds?: string[];
    eventId?: string;
    ignored?: 'group' | 'event' | 'friend';
  }

  const resolved = React.useMemo((): ResolvedContext => {
    if (mode === 'create') {
      if (params.group) {
        if (groupQuery.data) {
          return {
            candidateIds: groupQuery.data.memberIds,
            currency: groupQuery.data.currency,
            groupId: groupQuery.data.id,
            groupMemberIds: groupQuery.data.memberIds,
          };
        }
        if (groupQuery.isSuccess) return { candidateIds: fallbackCandidateIds, ignored: 'group' };
        return { candidateIds: [] };
      }
      if (params.event) {
        if (eventQuery.data) {
          // `undefined` = the event's group is still loading; `null` = the
          // caller cannot see it (ADR 0013: then this is an event expense).
          const eventGroup = eventQuery.data.groupId
            ? (eventGroupQuery.data ?? (eventGroupQuery.isSuccess ? null : undefined))
            : undefined;
          const r = resolveEventParticipants(eventQuery.data, eventGroup);
          return {
            candidateIds: r.candidateIds,
            currency: r.currency,
            groupId: r.groupId,
            groupMemberIds: r.groupId ? eventGroupQuery.data?.memberIds : undefined,
            eventId: eventQuery.data.id,
          };
        }
        if (eventQuery.isSuccess) return { candidateIds: fallbackCandidateIds, ignored: 'event' };
        return { candidateIds: [] };
      }
      if (params.friend) {
        if (uid && acceptedFriendIds.includes(params.friend)) {
          return { candidateIds: [uid, params.friend] };
        }
        if (friendsQuery.isSuccess)
          return { candidateIds: fallbackCandidateIds, ignored: 'friend' };
        return { candidateIds: [] };
      }
      return { candidateIds: fallbackCandidateIds };
    }
    // edit — candidates: a group expense offers the group's members; an event
    // expense (no group) offers every event member plus the caller's friends;
    // otherwise the caller's friends. Whoever is already on the row always
    // stays a candidate, friend or not (ADR 0013: only ADDED members are checked).
    const base = expense?.groupId
      ? (groupQuery.data?.memberIds ?? [])
      : [...(expense?.eventId ? (eventQuery.data?.memberIds ?? []) : []), ...fallbackCandidateIds];
    return {
      candidateIds: Array.from(new Set([...base, ...(expense?.memberIds ?? [])])),
      groupId: expense?.groupId ?? undefined,
      groupMemberIds: expense?.groupId ? groupQuery.data?.memberIds : undefined,
      eventId: expense?.eventId ?? undefined,
    };
  }, [
    mode,
    params,
    groupQuery.data,
    groupQuery.isSuccess,
    eventQuery.data,
    eventQuery.isSuccess,
    eventGroupQuery.data,
    eventGroupQuery.isSuccess,
    friendsQuery.isSuccess,
    fallbackCandidateIds,
    acceptedFriendIds,
    uid,
    expense,
  ]);

  const profilesQuery = useProfiles(resolved.candidateIds);
  const names = React.useMemo(() => namesFrom(profilesQuery.data), [profilesQuery.data]);
  const candidates: Candidate[] = React.useMemo(
    () => resolved.candidateIds.map((id) => ({ id, name: names[id] ?? 'Unknown' })),
    [resolved.candidateIds, names],
  );

  // `?group=` and a group-backed `?event=` both end in a group; name it so the person knows where this lands.
  const contextGroupName = resolved.groupId
    ? (resolved.groupId === groupQuery.data?.id ? groupQuery.data : eventGroupQuery.data)?.name
    : undefined;

  const defaultCurrency = expense?.currency ?? resolved.currency ?? preferredCurrency;

  const form = useForm<ExpenseFormValues>({
    resolver: zodResolver(ExpenseFormValuesSchema),
    defaultValues:
      mode === 'edit' && expense
        ? {
            description: expense.description,
            amount: String(expense.amount),
            currency: expense.currency,
            date: expense.date,
            category: (expense.category as LegacyCategoryKey) ?? 'other',
            paidBy: expense.paidBy,
            participantIds: expense.splits.map((s) => s.userId),
            splitType: expense.splitType,
            // Populated for real right after mount by the effect below (it
            // needs `expense.splits[].amount`/`.percentage`, not just ids).
            shares: {},
            notes: expense.notes ?? '',
          }
        : {
            description: '',
            amount: '',
            currency: defaultCurrency,
            date: formatCalendarDate(new Date()),
            category: 'other',
            paidBy: uid ?? '',
            participantIds: [],
            splitType: 'equal',
            shares: {},
            notes: '',
          },
  });

  // Edit mode's initial `shares` needs the ACTUAL per-split shares (exact
  // dollar amount, or percentage), computed once from the loaded expense —
  // done here (not inline above) because it reads `expense.splits`, not
  // `expense.splitType` twice.
  const editSharesAppliedRef = React.useRef(false);
  React.useEffect(() => {
    if (mode !== 'edit' || !expense || editSharesAppliedRef.current) return;
    editSharesAppliedRef.current = true;
    const shares: Record<string, number> = {};
    for (const split of expense.splits) {
      shares[split.userId] =
        expense.splitType === 'percentage' ? (split.percentage ?? 0) : split.amount;
    }
    form.setValue('shares', shares);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, guarded by the ref
  }, [mode, expense]);

  // Create-mode context defaults (currency / paidBy / participants), applied
  // ONCE the resolution path has settled and only while the user hasn't
  // touched the form yet — a query resolving after the user already started
  // typing must never clobber their input.
  const defaultsAppliedRef = React.useRef(false);
  // The event path no longer depends on friendships (every event member is a
  // candidate); it only waits for the event's own group when it has one.
  const eventContextSettled =
    eventQuery.isSuccess &&
    (!eventQuery.data || !eventQuery.data.groupId || eventGroupQuery.isSuccess);
  const contextSettled =
    mode === 'create' &&
    (params.group
      ? groupQuery.isSuccess
      : params.event
        ? eventContextSettled
        : friendsQuery.isSuccess);
  // The splitter's status stays silent until the defaults are in (plan B19d). Not
  // `contextSettled`: that is true one render BEFORE this effect sets the
  // participants, and a browser paints that render, so the status region would
  // hold "Select at least one participant." for a state nobody caused.
  const [splitterReady, setSplitterReady] = React.useState(mode === 'edit');
  React.useEffect(() => {
    if (mode !== 'create' || defaultsAppliedRef.current || !contextSettled) return;
    defaultsAppliedRef.current = true;
    if (!form.formState.isDirty) {
      form.setValue('currency', resolved.currency ?? preferredCurrency);
      form.setValue('paidBy', uid ?? '');
      form.setValue('participantIds', resolved.candidateIds);
    }
    // Batched with the setValue calls above: the first render with a ready splitter
    // already has the participants.
    setSplitterReady(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, guarded by the ref
  }, [mode, contextSettled]);

  const [files, setFiles] = React.useState<File[]>([]);
  const [fileError, setFileError] = React.useState<string | null>(null);
  const [invariantError, setInvariantError] = React.useState<string | null>(null);
  const [editError, setEditError] = React.useState<'gone' | 'changed' | null>(null);

  const createId = React.useMemo(
    () => (mode === 'create' ? expensesRepo.generateId() : undefined),
    [mode],
  );

  // Plan B19c (ADR 0015): with no connection Save is blocked and explained; what was typed stays put.
  const write = useCanWrite();
  const createMutation = useCreateExpenseWithReceipts();
  const updateMutation = useUpdateExpense();
  const addReceiptsMutation = useAddReceipts();
  const removeReceiptMutation = useRemoveReceipt();

  const pending =
    createMutation.isPending || updateMutation.isPending || addReceiptsMutation.isPending;

  // "By item" (F5b): stored as `exact` with materialised splits; items and extras ride along as overflow fields.
  // A reopened itemized expense starts in this mode. `editorOpened` keeps the editor (and its lines) mounted once
  // it has been used, so a mis-tap on another method does not throw the receipt away.
  const [byItem, setByItem] = React.useState(
    () => mode === 'edit' && Boolean(expense?.items?.length),
  );
  const [editorOpened, setEditorOpened] = React.useState(byItem);
  const [itemized, setItemized] = React.useState<ItemizedResult | null>(null);
  const itemizedReasonId = React.useId();
  const itemsBlocked = byItem && itemized?.ok !== true;
  // A receipt the form already shows: stored ones (edit) and files picked this session.
  const hasReceipts = (mode === 'edit' ? (expense?.images?.length ?? 0) : 0) + files.length > 0;

  const watchedSplitType = form.watch('splitType');
  const watchedParticipantIds = form.watch('participantIds');
  const watchedShares = form.watch('shares');
  const watchedAmountRaw = form.watch('amount');
  const watchedCurrency = form.watch('currency');
  const amount = Number(watchedAmountRaw) || 0;

  async function handleValid(values: ExpenseFormValues) {
    // Save is aria-disabled while the items do not add up (the reason is on the page); a click still submits.
    if (byItem && itemized?.ok !== true) return;
    const splitValidation = byItem
      ? { valid: true as const, message: undefined }
      : validateSplit(
          values.splitType,
          Number(values.amount),
          values.participantIds,
          values.shares,
          values.currency,
        );
    if (!splitValidation.valid) {
      // Not the bare `message`: the splitter's polite status region already says "$20.00 left to assign" as the
      // person types, and the same sentence from this assertive toast would be one fact announced by two live
      // regions (plan B19d). Prefixed, it is also an error that makes sense on its own: the save was refused.
      notifyError(`Can't save yet: ${splitValidation.message ?? 'the split is not balanced'}.`);
      return;
    }

    const splits =
      byItem && itemized?.ok
        ? itemized.splits
        : buildSplits(
            values.splitType,
            Number(values.amount),
            values.participantIds,
            values.paidBy,
            values.shares,
            values.currency,
          );
    const memberIds = resolveMemberIds({
      mode,
      participantIds: values.participantIds,
      paidBy: values.paidBy,
      uid,
      groupMemberIds: resolved.groupMemberIds,
      hasGroup: Boolean(resolved.groupId),
      existingMemberIds: expense?.memberIds,
    });

    // Defensive pre-submit check (risk:high): mirrors the database's rule for
    // people ADDED to the row (`expenses_insert` / `guard_expenses`, ADR 0013)
    // — group member when the row has a group; otherwise an event member or an
    // accepted friend when it has an event; otherwise an accepted friend.
    // Existing members are never re-checked. Never trust client state to have
    // kept this true on its own (a friendship can be revoked out from under an
    // already-selected participant) — refuse BEFORE sending a request RLS would
    // only deny anyway. Skipped while the group/event members are unknown (a
    // query still loading or not visible): RLS decides either way. UX only.
    const eventMemberIds =
      !resolved.groupId && resolved.eventId ? eventQuery.data?.memberIds : undefined;
    const contextKnown = resolved.groupId
      ? Boolean(resolved.groupMemberIds)
      : resolved.eventId
        ? Boolean(eventMemberIds)
        : true;
    if (
      uid &&
      contextKnown &&
      violatesAddedMembersRule(memberIds, mode === 'edit' ? (expense?.memberIds ?? []) : [], {
        uid,
        acceptedFriendIds,
        groupMemberIds: resolved.groupId ? resolved.groupMemberIds : undefined,
        eventMemberIds,
      })
    ) {
      setInvariantError(
        "Something about who's on this expense changed. Please review the participants and try again.",
      );
      return;
    }
    setInvariantError(null);

    if (mode === 'create') {
      if (!uid || !createId) return;
      const input: CreateExpenseInput = {
        groupId: resolved.groupId ?? null,
        description: values.description,
        amount: Number(values.amount),
        currency: values.currency,
        paidBy: values.paidBy,
        splitType: values.splitType,
        splits,
        date: values.date,
        category: values.category,
        notes: values.notes || undefined,
        memberIds,
        createdBy: uid,
        eventId: resolved.eventId,
        ...(byItem && itemized?.ok ? { items: itemized.items, itemExtras: itemized.extras } : {}),
      };

      try {
        const result = await createMutation.mutateAsync({ id: createId, input, files });
        // afterNavigation: true — the location.assign() right below is a
        // full page load in this static MPA that would otherwise discard
        // this toast (including the partial-failure honesty message)
        // before it renders (plan B17b amendment, ADR 0008).
        if (result.failedUploadCount > 0) {
          notifyError(
            `Expense saved, but ${result.failedUploadCount} receipt${result.failedUploadCount === 1 ? '' : 's'} couldn't be uploaded. You can add ${result.failedUploadCount === 1 ? 'it' : 'them'} again from Edit.`,
            { afterNavigation: true },
          );
        } else {
          notifySuccess('Expense saved', { afterNavigation: true });
        }
        window.location.assign(withBase(`/expenses/${result.expense.id}`));
      } catch (error) {
        notifyError(writeErrorMessage(error, 'Could not save this expense. Please try again.'));
      }
      return;
    }

    // edit
    if (!expense) return;
    setEditError(null);
    try {
      // Only what the person changed (plan B21f): a full-form write from a stale copy reverts whatever someone
      // else changed in the meantime. `expectedUpdatedAt` makes the repo refuse if the row moved since it loaded.
      const patch = diffExpensePatch(
        { ...expense, category: expense.category ?? 'other' },
        {
          description: values.description,
          amount: Number(values.amount),
          currency: values.currency,
          paidBy: values.paidBy,
          splitType: values.splitType,
          splits,
          date: values.date,
          category: values.category,
          notes: values.notes || undefined,
          memberIds,
          // Itemized overflow keys: the new ones while By item is on; `null` clears what was there (the
          // overflow merge can only overwrite) so a leftover receipt never contradicts the new split.
          ...(byItem && itemized?.ok
            ? { items: itemized.items, itemExtras: itemized.extras }
            : {
                ...(expense.items ? { items: null } : {}),
                ...(expense.itemExtras ? { itemExtras: null } : {}),
              }),
        },
      );
      if (Object.keys(patch).length > 0) {
        await updateMutation.mutateAsync({
          id: expense.id,
          patch,
          ...(expense.updatedAt ? { expectedUpdatedAt: expense.updatedAt } : {}),
        });
      }

      let failedUploadCount = 0;
      if (files.length > 0) {
        const receiptResult = await addReceiptsMutation.mutateAsync({ id: expense.id, files });
        failedUploadCount = receiptResult.failedUploadCount;
      }

      // afterNavigation: true — see the create branch above for why.
      if (failedUploadCount > 0) {
        notifyError(
          `Expense saved, but ${failedUploadCount} receipt${failedUploadCount === 1 ? '' : 's'} couldn't be uploaded. You can add ${failedUploadCount === 1 ? 'it' : 'them'} again from Edit.`,
          { afterNavigation: true },
        );
      } else {
        notifySuccess('Expense saved', { afterNavigation: true });
      }
      window.location.assign(withBase(`/expenses/${expense.id}`));
    } catch (error) {
      // A row that is gone or changed is not a retryable failure and must never read as "saved" (plan B21f).
      if (error instanceof expensesRepo.ExpenseNotFoundError) {
        setEditError('gone');
      } else if (error instanceof expensesRepo.ExpenseConflictError) {
        setEditError('changed');
      } else {
        notifyError(writeErrorMessage(error, 'Could not save this expense. Please try again.'));
      }
    }
  }

  async function handleRemoveExistingReceipt(path: string) {
    if (!expense || refuseIfOffline()) return;
    try {
      await removeReceiptMutation.mutateAsync({ id: expense.id, path });
      notifySuccess('Receipt removed');
    } catch (error) {
      notifyError(writeErrorMessage(error, 'Could not remove this receipt.'));
    }
  }

  // Plan B21f: names and participants that failed to load must not degrade into a form offering only "Unknown".
  // Same ErrorState + Retry as the group, friend and event forms.
  const failedQueries = [
    mode === 'create' && !params.group && !params.event ? friendsQuery : null,
    mode === 'create' && params.group ? groupQuery : null,
    mode === 'create' && params.event ? eventQuery : null,
    profilesQuery,
  ].filter((query): query is NonNullable<typeof query> => query !== null && query.isError);
  if (failedQueries.length > 0) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-10">
        <ErrorState
          title="Something went wrong loading the people for this expense"
          hint='Please try again in a moment. If this keeps happening, you can report it with the "Report an issue" button.'
          action={
            <Button
              type="button"
              onClick={() => failedQueries.forEach((query) => void query.refetch())}
            >
              Retry
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <Form {...form}>
      <form
        onSubmit={(event) => {
          if (refuseIfOffline(event)) return;
          return form.handleSubmit(handleValid)(event);
        }}
        noValidate
        className={cn(
          'mx-auto flex flex-col gap-6 px-4 py-10',
          // Room for the receipt beside the items (spec F5 §3).
          byItem && hasReceipts ? 'max-w-4xl' : 'max-w-2xl',
        )}
      >
        {/* Not an <h1> on purpose: the mounting island/route view (`ExpenseFormIsland`/`ExpenseEditView`) owns
            the page's ONE <h1>, sr-only and OUTSIDE the auth-gated subtree (same as `ExpenseDetailView`'s
            `Editable` heading), so axe's `page-has-heading-one` passes in every auth state, not just this one. */}
        <p className="font-display text-2xl font-semibold text-foreground">
          {mode === 'create' ? 'New expense' : 'Edit expense'}
        </p>

        {mode === 'create' && contextGroupName && (
          <p className="text-sm text-muted-foreground">
            Adding to <span className="font-medium text-foreground">{contextGroupName}</span>
          </p>
        )}

        {resolved.ignored && (
          <p
            role="status"
            className="rounded-md border border-border bg-muted px-3 py-2 text-sm text-muted-foreground"
          >
            We couldn&apos;t find that {resolved.ignored} — showing your friends instead.
          </p>
        )}

        <p className="text-xs text-muted-foreground">Fields marked * are required.</p>

        <FormField
          control={form.control}
          name="description"
          render={({ field }) => (
            <FormItem>
              <FormLabel htmlFor="expense-form-description">
                Description <span aria-hidden="true">*</span>
              </FormLabel>
              <FormControl>
                <Input
                  id="expense-form-description"
                  aria-required="true"
                  placeholder="e.g., Dinner at restaurant"
                  {...field}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <div className="grid grid-cols-2 gap-4">
          <FormField
            control={form.control}
            name="amount"
            render={({ field }) => (
              <FormItem>
                <FormLabel htmlFor="expense-form-amount">
                  {byItem ? 'Receipt total' : 'Amount'} <span aria-hidden="true">*</span>
                </FormLabel>
                <FormControl>
                  <Input
                    id="expense-form-amount"
                    aria-required="true"
                    aria-describedby={
                      byItem && itemized?.ok === false && itemized.mismatch
                        ? ITEMIZED_MISMATCH_ID
                        : undefined
                    }
                    inputMode="decimal"
                    placeholder="0.00"
                    {...field}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="currency"
            render={({ field }) => (
              <FormItem>
                <FormControl>
                  <CurrencySelector
                    id="expense-form-currency"
                    value={field.value}
                    onChange={field.onChange}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>

        <div className="grid grid-cols-2 gap-4">
          <FormField
            control={form.control}
            name="date"
            render={({ field }) => (
              <FormItem className="flex flex-col">
                <FormLabel htmlFor="expense-form-date">Date</FormLabel>
                <FormControl>
                  <DatePicker
                    value={field.value ? parseCalendarDate(field.value) : undefined}
                    onValueChange={(date) => field.onChange(date ? formatCalendarDate(date) : '')}
                    triggerProps={{ id: 'expense-form-date' }}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="category"
            render={({ field }) => (
              <FormItem className="flex flex-col">
                <FormLabel htmlFor="expense-form-category">Category</FormLabel>
                <FormControl>
                  <select
                    id="expense-form-category"
                    value={field.value}
                    onChange={field.onChange}
                    className="h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                  >
                    {LEGACY_CATEGORY_KEYS.map((key) => (
                      <option key={key} value={key}>
                        {CATEGORY_LABELS[key]}
                      </option>
                    ))}
                  </select>
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>

        <FormField
          control={form.control}
          name="paidBy"
          render={({ field }) => (
            <FormItem>
              <FormControl>
                <ParticipantPicker
                  candidates={candidates}
                  participantIds={watchedParticipantIds}
                  onParticipantIdsChange={(ids) =>
                    form.setValue('participantIds', ids, { shouldDirty: true })
                  }
                  paidBy={field.value}
                  onPaidByChange={field.onChange}
                />
              </FormControl>
              <FormMessage />
              {form.formState.errors.participantIds && (
                <p className="text-sm font-medium text-destructive">
                  {form.formState.errors.participantIds.message}
                </p>
              )}
            </FormItem>
          )}
        />

        <ExpenseSplitter
          splitType={watchedSplitType}
          onSplitTypeChange={(type) => form.setValue('splitType', type, { shouldDirty: true })}
          byItem={byItem}
          onByItemChange={(on) => {
            setByItem(on);
            if (on) {
              setEditorOpened(true);
              form.setValue('splitType', 'exact', { shouldDirty: true });
            }
          }}
          itemsEditor={
            editorOpened ? (
              <React.Suspense
                fallback={<p className="text-sm text-muted-foreground">Loading the item editor…</p>}
              >
                <ItemizedSplitEditor
                  participantIds={watchedParticipantIds}
                  names={names}
                  currency={watchedCurrency}
                  payerId={form.watch('paidBy')}
                  receiptTotal={amount > 0 ? amount : null}
                  initialItems={expense?.items}
                  initialExtras={expense?.itemExtras}
                  onResult={setItemized}
                  receipts={{ paths: mode === 'edit' ? (expense?.images ?? []) : [], files }}
                />
              </React.Suspense>
            ) : undefined
          }
          participantIds={watchedParticipantIds}
          amount={amount}
          currency={watchedCurrency}
          shares={watchedShares}
          onSharesChange={(shares) => form.setValue('shares', shares, { shouldDirty: true })}
          names={names}
          // Create mode starts with nobody selected until the context (friends, group or event) has answered.
          ready={splitterReady}
        />
        <FormField
          control={form.control}
          name="notes"
          render={({ field }) => (
            <FormItem>
              <FormLabel htmlFor="expense-form-notes">Notes</FormLabel>
              <FormControl>
                <Textarea id="expense-form-notes" placeholder="Optional" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        {mode === 'edit' && expense?.images && expense.images.length > 0 && (
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium text-foreground">Existing receipts</span>
            <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
              {expense.images.map((path) => (
                <li key={path} className="relative">
                  <ReceiptImage
                    path={path}
                    alt="Existing receipt"
                    className="h-20 w-full rounded-md object-cover"
                  />
                  <button
                    type="button"
                    onClick={() => handleRemoveExistingReceipt(path)}
                    aria-label={`Remove existing receipt ${path}`}
                    disabled={removeReceiptMutation.isPending}
                    {...write.blocked}
                    className="absolute -right-1.5 -top-1.5 rounded-full bg-background px-1 text-xs text-muted-foreground shadow ring-1 ring-border hover:text-foreground aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium text-foreground">Receipts</span>
          <ReceiptUploader
            files={files}
            onChange={setFiles}
            existingCount={mode === 'edit' ? (expense?.images?.length ?? 0) : 0}
            onError={setFileError}
          />
          {fileError && (
            <p role="alert" className="text-sm text-destructive">
              {fileError}
            </p>
          )}
        </div>

        {editError === 'gone' && (
          <p role="alert" className="text-sm font-medium text-destructive">
            This expense no longer exists, so your changes were not saved.{' '}
            <a href={withBase('/expenses/list')} className="underline">
              Back to expenses
            </a>
          </p>
        )}
        {editError === 'changed' && (
          <p role="alert" className="text-sm font-medium text-destructive">
            This expense changed since you opened it, so your changes were not saved. Reload the
            page to see the latest version, then make your edit again.
          </p>
        )}

        {invariantError && (
          <p role="alert" className="text-sm font-medium text-destructive">
            {invariantError}
          </p>
        )}

        <OfflineWriteNotice write={write} />
        {itemsBlocked && (
          <p id={itemizedReasonId} className="text-sm text-muted-foreground">
            {itemized?.ok === false ? itemized.reason : 'Loading the item editor…'}
          </p>
        )}
        <Button
          type="submit"
          disabled={pending}
          aria-busy={pending}
          // Offline wins: its sentence is the more basic reason. Never a bare `disabled`: the reason must be heard.
          {...(write.blocked ??
            (itemsBlocked
              ? { 'aria-disabled': true as const, 'aria-describedby': itemizedReasonId }
              : undefined))}
        >
          {pending ? 'Saving…' : mode === 'create' ? 'Save expense' : 'Save changes'}
        </Button>
      </form>
    </Form>
  );
}
