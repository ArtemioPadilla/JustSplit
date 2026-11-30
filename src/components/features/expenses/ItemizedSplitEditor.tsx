import * as React from 'react';
import { PlusIcon, Trash2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ReceiptImage } from '@/components/features/ReceiptImage';
import { decimalsFor } from '@/domain/currency';
import {
  ItemizeNegativeShareError,
  ItemizeUnitError,
  itemsToSplits,
  reconcile,
  splitDifferenceEqually,
} from '@/domain/itemize';
import { cn } from '@/lib/utils';
import {
  ItemExtrasSchema,
  ItemsSchema,
  MAX_ITEMS,
  MAX_ITEM_NAME,
  type Item,
  type ItemExtra,
} from '@/schemas/items';
import { EXTRA_KIND_LABELS, ITEMIZED_MISMATCH_ID, type ItemizedResult } from './itemized-shared';

/**
 * The "By item" editor (F5b, spec F5 §3 and §6): receipt lines, who had each, and tax/tip/service/discount
 * extras. It turns them into the existing `exact` split through `domain/itemize.ts` (F5a); nothing here does
 * split maths of its own. Loaded lazily by `ExpenseForm` when the method is chosen, so `/expenses/new` keeps its
 * budget (`src/tests/lazy-boundaries.test.ts`).
 *
 * The editor owns its rows as text (what the person typed) and reports one `ItemizedResult` per change through
 * `onResult`: either the materialised splits, or the one reason saving is blocked. It never blocks typing.
 */

/** How long the per-person totals must stay unchanged before they are announced (one sentence, not a stream). */
const ANNOUNCE_DELAY_MS = 500;

interface Row {
  id: string;
  name: string;
  price: string;
  userIds: string[];
  byQuantity: boolean;
  quantity: string;
  units: Record<string, string>;
}

interface ExtraRow {
  id: string;
  kind: ItemExtra['kind'];
  mode: ItemExtra['mode'];
  value: string;
  distribution: ItemExtra['distribution'];
}

export interface ItemizedSplitEditorProps {
  /** Everyone who may be on a line (the form's "Split with" selection). */
  participantIds: string[];
  names: Record<string, string>;
  currency: string;
  payerId: string;
  /** The form's amount field, read as the receipt total. `null` while it is empty or not a number. */
  receiptTotal: number | null;
  /** An expense that already has items reopens with them. */
  initialItems?: Item[];
  initialExtras?: ItemExtra[];
  onResult: (result: ItemizedResult) => void;
  /** A receipt the form already shows: stored paths (edit) and files picked this session. Not an uploader. */
  receipts?: { paths: string[]; files: File[] };
}

let counter = 0;
const newId = (prefix: string): string => `${prefix}${Date.now().toString(36)}${(counter += 1)}`;

function rowFromItem(item: Item): Row {
  const byQuantity = item.shares !== undefined;
  return {
    id: item.id,
    name: item.name,
    price: String(item.amount),
    userIds: item.userIds,
    byQuantity,
    quantity: item.quantity !== undefined ? String(item.quantity) : '',
    units: Object.fromEntries(Object.entries(item.shares ?? {}).map(([id, n]) => [id, String(n)])),
  };
}

const blankRow = (userIds: string[]): Row => ({
  id: newId('item-'),
  name: '',
  price: '',
  userIds,
  byQuantity: false,
  quantity: '',
  units: {},
});

const extraRowFromExtra = (extra: ItemExtra): ExtraRow => ({
  id: newId('extra-'),
  kind: extra.kind,
  mode: extra.mode,
  value: String(extra.value),
  distribution: extra.distribution,
});

/** A typed amount as a number; `null` for blank, zero, negative or not a number (a comma is accepted as a point). */
function parsePositive(text: string): number | null {
  const trimmed = text.trim().replace(',', '.');
  if (trimmed === '') return null;
  const n = Number(trimmed);
  return Number.isFinite(n) && n > 0 ? n : null;
}

const fmt = (n: number, currency: string): string => n.toFixed(decimalsFor(currency));
const labelOf = (row: Row, index: number): string => row.name.trim() || `Item ${index + 1}`;

interface Computed {
  result: ItemizedResult;
  /** Present while the items are well-formed: the per-person totals as they stand, even if the total is off. */
  perPerson?: { userId: string; amount: number }[];
  itemsTotal?: number;
  total?: number;
  /** items + extras minus the receipt total, in the currency: negative when the items overshoot. */
  difference?: number;
  /** Why the discount cannot be applied, in the editor's own words (names, not ids). */
  problem?: string;
  items?: Item[];
  extras?: ItemExtra[];
}

function compute(
  rows: Row[],
  extraRows: ExtraRow[],
  participants: string[],
  names: Record<string, string>,
  currency: string,
  payerId: string,
  receiptTotal: number | null,
): Computed {
  const nameOf = (id: string): string => names[id] ?? 'Someone';
  const invalid = (reason: string): Computed => ({
    result: { ok: false, reason, mismatch: false },
  });

  if (rows.length === 0) return invalid('Add at least one item.');

  const items: Item[] = [];
  for (const [index, row] of rows.entries()) {
    const label = `Item ${index + 1}`;
    const amount = parsePositive(row.price);
    if (amount === null) return invalid(`${label} needs a price.`);
    // Only people who are still on the expense; the order of the "Split with" list keeps the output stable.
    const userIds = participants.filter((id) => row.userIds.includes(id));
    if (userIds.length === 0) return invalid(`${label} needs at least one person.`);
    const item: Item = { id: row.id, name: row.name.trim(), amount, userIds };
    if (row.byQuantity) {
      const shares: Record<string, number> = {};
      for (const id of userIds) shares[id] = Number(row.units[id]?.replace(',', '.') ?? 0) || 0;
      if (Object.values(shares).some((n) => n < 0) || Object.values(shares).every((n) => n === 0)) {
        return invalid(`${label} needs a quantity for at least one person.`);
      }
      item.shares = shares;
      const quantity = parsePositive(row.quantity);
      if (quantity !== null) item.quantity = quantity;
    }
    items.push(item);
  }

  const extras: ItemExtra[] = [];
  for (const [index, row] of extraRows.entries()) {
    const value = parsePositive(row.value);
    if (value === null) return invalid(`Extra ${index + 1} needs a value.`);
    extras.push({ kind: row.kind, mode: row.mode, value, distribution: row.distribution });
  }
  if (!ItemsSchema.safeParse(items).success) return invalid('One of the items is not valid.');
  if (!ItemExtrasSchema.safeParse(extras).success)
    return invalid('One of the extras is not valid.');

  const rec = reconcile(items, extras, receiptTotal ?? 0, currency);
  // The per-person totals for the items as they stand, matched to their own total so a gap does not hide them.
  let perPerson: { userId: string; amount: number }[] | undefined;
  let problem: string | undefined;
  try {
    perPerson = itemsToSplits(items, extras, rec.total, payerId, currency).splits;
  } catch (error) {
    if (error instanceof ItemizeNegativeShareError) {
      problem = `The discount would give ${nameOf(error.userId)} a negative share. Spread it in proportion to the items instead.`;
    } else if (error instanceof ItemizeUnitError) {
      problem = error.message;
    } else {
      problem = 'These items could not be split.';
    }
  }
  const base = { perPerson, itemsTotal: rec.itemsTotal, total: rec.total, items, extras, problem };
  if (problem) return { ...base, result: { ok: false, reason: problem, mismatch: false } };
  // Typing the receipt total comes after the items, so its absence is a reason to wait, not a mismatch to shout about.
  if (receiptTotal === null) {
    return { ...base, result: { ok: false, reason: 'Enter the receipt total.', mismatch: false } };
  }
  if (rec.difference !== 0) {
    return {
      ...base,
      difference: rec.difference,
      result: {
        ok: false,
        reason: "The items don't add up to the receipt total yet.",
        mismatch: true,
      },
    };
  }
  return {
    ...base,
    difference: 0,
    result: {
      ok: true,
      items,
      extras,
      splits: perPerson!.map((s) => ({ userId: s.userId, amount: s.amount })),
    },
  };
}

export function ItemizedSplitEditor({
  participantIds,
  names,
  currency,
  payerId,
  receiptTotal,
  initialItems,
  initialExtras,
  onResult,
  receipts,
}: ItemizedSplitEditorProps) {
  const [rows, setRows] = React.useState<Row[]>(() =>
    initialItems && initialItems.length > 0
      ? initialItems.map(rowFromItem)
      : [blankRow(participantIds)],
  );
  const [extraRows, setExtraRows] = React.useState<ExtraRow[]>(() =>
    (initialExtras ?? []).map(extraRowFromExtra),
  );
  const nameOf = (id: string): string => names[id] ?? 'Someone';

  const participantKey = participantIds.join('|');
  const computed = React.useMemo(
    () => compute(rows, extraRows, participantIds, names, currency, payerId, receiptTotal),
    // `participantIds` by its content: the form passes a fresh array on some renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, extraRows, participantKey, names, currency, payerId, receiptTotal],
  );

  // The form decides whether Save is blocked from this, so it is reported on every change.
  // Deduplicated by content: a parent that rebuilds `names` on every render must not turn each report into a
  // re-render of itself.
  const lastReported = React.useRef<string | null>(null);
  React.useEffect(() => {
    const key = JSON.stringify(computed.result);
    if (lastReported.current === key) return;
    lastReported.current = key;
    onResult(computed.result);
  }, [computed.result, onResult]);

  // Enter in a price adds a line and puts the cursor in its name.
  const nameRefs = React.useRef(new Map<string, HTMLInputElement>());
  const [focusRowId, setFocusRowId] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (focusRowId === null) return;
    nameRefs.current.get(focusRowId)?.focus();
    setFocusRowId(null);
  }, [focusRowId]);

  const atMax = rows.length >= MAX_ITEMS;
  function addRow() {
    if (atMax) return;
    const row = blankRow(participantIds);
    setRows((current) => [...current, row]);
    setFocusRowId(row.id);
  }
  const updateRow = (id: string, patch: Partial<Row>) =>
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  const updateExtra = (id: string, patch: Partial<ExtraRow>) =>
    setExtraRows((current) => current.map((row) => (row.id === id ? { ...row, ...patch } : row)));

  function toggleUser(row: Row, userId: string) {
    // Rows keep ids that are no longer participants; only the visible selection matters, so work from it.
    const selected = participantIds.filter((id) => row.userIds.includes(id));
    const next = selected.includes(userId)
      ? selected.filter((id) => id !== userId)
      : [...selected, userId];
    updateRow(row.id, { userIds: next });
  }
  function toggleEveryone(row: Row) {
    const all = participantIds.every((id) => row.userIds.includes(id));
    updateRow(row.id, { userIds: all ? [] : participantIds });
  }

  function splitDifference() {
    if (!computed.items || !computed.extras || receiptTotal === null) return;
    const next = splitDifferenceEqually(computed.items, computed.extras, receiptTotal, currency);
    setExtraRows(next.map(extraRowFromExtra));
  }

  // One polite sentence, once the totals have stopped changing. Silent on mount: nothing changed yet.
  const sentence = computed.perPerson
    ? `Per person: ${computed.perPerson
        .map((p) => `${nameOf(p.userId)} ${fmt(p.amount, currency)}`)
        .join(', ')}. Total ${fmt(computed.total ?? 0, currency)}.`
    : '';
  const [announced, setAnnounced] = React.useState('');
  const lastSentence = React.useRef(sentence);
  React.useEffect(() => {
    if (lastSentence.current === sentence) return;
    lastSentence.current = sentence;
    const timer = setTimeout(() => setAnnounced(sentence), ANNOUNCE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [sentence]);

  const hasReceipts = (receipts?.paths.length ?? 0) + (receipts?.files.length ?? 0) > 0;
  const diff = computed.difference;
  const baseId = React.useId();

  return (
    <div className={cn('flex flex-col gap-4', hasReceipts && 'lg:grid lg:grid-cols-[1fr_16rem]')}>
      {hasReceipts && receipts && (
        <div className="lg:order-2 lg:sticky lg:top-4 lg:self-start">
          <ReceiptReference paths={receipts.paths} files={receipts.files} />
        </div>
      )}

      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-col gap-3">
          {rows.map((row, index) => {
            const label = labelOf(row, index);
            const legend = row.name.trim() ? `Item ${index + 1}: ${row.name.trim()}` : label;
            const selected = participantIds.filter((id) => row.userIds.includes(id));
            const everyone = participantIds.length > 0 && selected.length === participantIds.length;
            const fieldId = `${baseId}-${row.id}`;
            return (
              <fieldset
                key={row.id}
                className="flex flex-col gap-3 rounded-md border border-border p-3"
              >
                <legend className="px-1 text-sm font-medium text-foreground">{legend}</legend>
                <div className="grid grid-cols-[1fr_7rem] gap-2">
                  <div className="flex flex-col gap-1">
                    <label htmlFor={`${fieldId}-name`} className="text-xs text-muted-foreground">
                      Name
                    </label>
                    <Input
                      id={`${fieldId}-name`}
                      ref={(element) => {
                        if (element) nameRefs.current.set(row.id, element);
                        else nameRefs.current.delete(row.id);
                      }}
                      value={row.name}
                      maxLength={MAX_ITEM_NAME}
                      placeholder={`Item ${index + 1}`}
                      onChange={(e) => updateRow(row.id, { name: e.target.value })}
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label htmlFor={`${fieldId}-price`} className="text-xs text-muted-foreground">
                      Price
                    </label>
                    <Input
                      id={`${fieldId}-price`}
                      inputMode="decimal"
                      value={row.price}
                      placeholder="0.00"
                      className="text-right tabular-nums"
                      onChange={(e) => updateRow(row.id, { price: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter') return;
                        // Enter adds the next line; it must not submit the whole expense.
                        e.preventDefault();
                        addRow();
                      }}
                    />
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    aria-pressed={everyone}
                    aria-label={`Everyone had ${label}`}
                    onClick={() => toggleEveryone(row)}
                    className={chipClass}
                  >
                    Everyone
                  </button>
                  {participantIds.map((id) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={selected.includes(id)}
                      aria-label={`${nameOf(id)} had ${label}`}
                      onClick={() => toggleUser(row, id)}
                      className={chipClass}
                    >
                      {nameOf(id)}
                    </button>
                  ))}
                </div>

                <label className="flex items-center gap-2 text-sm text-foreground">
                  <input
                    type="checkbox"
                    checked={row.byQuantity}
                    onChange={(e) => updateRow(row.id, { byQuantity: e.target.checked })}
                  />
                  Split by quantity
                </label>
                {row.byQuantity && (
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="flex flex-col gap-1">
                      <label htmlFor={`${fieldId}-qty`} className="text-xs text-muted-foreground">
                        Quantity
                      </label>
                      <Input
                        id={`${fieldId}-qty`}
                        inputMode="decimal"
                        value={row.quantity}
                        className="w-20"
                        onChange={(e) => updateRow(row.id, { quantity: e.target.value })}
                      />
                    </div>
                    {selected.map((id) => (
                      <div key={id} className="flex flex-col gap-1">
                        <label
                          htmlFor={`${fieldId}-units-${id}`}
                          className="text-xs text-muted-foreground"
                        >
                          {`${nameOf(id)}'s units of ${label}`}
                        </label>
                        <Input
                          id={`${fieldId}-units-${id}`}
                          inputMode="decimal"
                          value={row.units[id] ?? ''}
                          className="w-20"
                          onChange={(e) =>
                            updateRow(row.id, { units: { ...row.units, [id]: e.target.value } })
                          }
                        />
                      </div>
                    ))}
                  </div>
                )}

                <div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={`Remove ${legend}`}
                    onClick={() => setRows((current) => current.filter((r) => r.id !== row.id))}
                  >
                    <Trash2Icon aria-hidden="true" />
                    Remove
                  </Button>
                </div>
              </fieldset>
            );
          })}
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={addRow}
              aria-disabled={atMax || undefined}
            >
              <PlusIcon aria-hidden="true" />
              Add item
            </Button>
            {atMax && (
              <span className="ml-2 text-xs text-muted-foreground">Up to {MAX_ITEMS} items.</span>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-3">
          <h3 className="text-sm font-medium text-foreground">Tax, tip, service or discount</h3>
          {extraRows.map((row, index) => {
            const fieldId = `${baseId}-${row.id}`;
            return (
              <fieldset
                key={row.id}
                className="flex flex-wrap items-end gap-3 rounded-md border border-border p-3"
              >
                <legend className="px-1 text-sm font-medium text-foreground">
                  Extra {index + 1}
                </legend>
                <div className="flex flex-col gap-1">
                  <label htmlFor={`${fieldId}-kind`} className="text-xs text-muted-foreground">
                    Type
                  </label>
                  <select
                    id={`${fieldId}-kind`}
                    value={row.kind}
                    onChange={(e) =>
                      updateExtra(row.id, { kind: e.target.value as ItemExtra['kind'] })
                    }
                    className={selectClass}
                  >
                    {(Object.keys(EXTRA_KIND_LABELS) as ItemExtra['kind'][]).map((kind) => (
                      <option key={kind} value={kind}>
                        {EXTRA_KIND_LABELS[kind]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor={`${fieldId}-value`} className="text-xs text-muted-foreground">
                    Value
                  </label>
                  <Input
                    id={`${fieldId}-value`}
                    inputMode="decimal"
                    value={row.value}
                    className="w-24 text-right tabular-nums"
                    onChange={(e) => updateExtra(row.id, { value: e.target.value })}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor={`${fieldId}-mode`} className="text-xs text-muted-foreground">
                    Unit
                  </label>
                  <select
                    id={`${fieldId}-mode`}
                    value={row.mode}
                    onChange={(e) =>
                      updateExtra(row.id, { mode: e.target.value as ItemExtra['mode'] })
                    }
                    className={selectClass}
                  >
                    <option value="percent">Percent</option>
                    <option value="amount">Amount</option>
                  </select>
                </div>
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor={`${fieldId}-distribution`}
                    className="text-xs text-muted-foreground"
                  >
                    Shared
                  </label>
                  <select
                    id={`${fieldId}-distribution`}
                    value={row.distribution}
                    onChange={(e) =>
                      updateExtra(row.id, {
                        distribution: e.target.value as ItemExtra['distribution'],
                      })
                    }
                    className={selectClass}
                  >
                    <option value="proportional">In proportion to items</option>
                    <option value="equal">Equally</option>
                  </select>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove extra ${index + 1}`}
                  onClick={() => setExtraRows((current) => current.filter((r) => r.id !== row.id))}
                >
                  <Trash2Icon aria-hidden="true" />
                  Remove
                </Button>
              </fieldset>
            );
          })}
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                setExtraRows((current) => [
                  ...current,
                  {
                    id: newId('extra-'),
                    kind: 'service',
                    mode: 'percent',
                    value: '',
                    distribution: 'proportional',
                  },
                ])
              }
            >
              <PlusIcon aria-hidden="true" />
              Add tax, tip or service
            </Button>
          </div>
        </div>

        {computed.problem && (
          <p className="text-sm font-medium text-destructive">{computed.problem}</p>
        )}

        {diff !== undefined && diff !== 0 && !computed.problem && (
          <div className="flex flex-col items-start gap-2 rounded-md border border-border bg-muted p-3">
            <p id={ITEMIZED_MISMATCH_ID} className="text-sm text-foreground">
              {`Items add up to ${fmt(computed.total ?? 0, currency)}, ${fmt(Math.abs(diff), currency)} ${
                diff > 0 ? 'less' : 'more'
              } than the receipt total. ${
                diff > 0
                  ? 'Add the missing item or assign the difference.'
                  : 'Remove an item or lower an extra, or share the difference.'
              }`}
            </p>
            <Button type="button" variant="outline" size="sm" onClick={splitDifference}>
              Split the difference equally
            </Button>
          </div>
        )}

        {computed.perPerson && (
          <div className="sticky bottom-0 flex flex-col gap-1 border-t border-border bg-background py-2 text-sm">
            <dl className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
              <div className="flex gap-1">
                <dt>Subtotal</dt>
                <dd className="tabular-nums text-foreground">
                  {fmt(computed.itemsTotal ?? 0, currency)}
                </dd>
              </div>
              <div className="flex gap-1">
                <dt>Total</dt>
                <dd className="tabular-nums text-foreground">
                  {fmt(computed.total ?? 0, currency)}
                </dd>
              </div>
            </dl>
            <ul aria-label="Per person" className="flex flex-wrap gap-x-4 gap-y-1">
              {computed.perPerson.map((p) => (
                <li key={p.userId} className="text-foreground">
                  {nameOf(p.userId)}{' '}
                  <span className="tabular-nums text-muted-foreground">
                    {fmt(p.amount, currency)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <p role="status" aria-live="polite" className="sr-only">
          {announced}
        </p>
      </div>
    </div>
  );
}

const chipClass =
  'inline-flex min-h-9 items-center rounded-full border border-input bg-background px-3 text-sm text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground';
const selectClass = 'h-10 rounded-md border border-input bg-background px-3 py-2 text-sm';

/**
 * The receipt, for reference while typing (spec §3): beside the editor from 1024px, a collapsible strip above it
 * on narrow screens. It only shows what the form already has; the uploader stays where it was.
 */
function ReceiptReference({ paths, files }: { paths: string[]; files: File[] }) {
  const [open, setOpen] = React.useState(
    () => typeof window !== 'undefined' && window.matchMedia?.('(min-width: 1024px)').matches,
  );
  const previews = usePreviewUrls(files);
  return (
    <details
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className="rounded-md border border-border p-2"
    >
      <summary className="cursor-pointer text-sm font-medium text-foreground">
        Receipt for reference
      </summary>
      <ul className="mt-2 flex flex-col gap-2">
        {paths.map((path) => (
          <li key={path}>
            <ReceiptImage
              path={path}
              alt="Existing receipt"
              className="max-h-96 w-full object-contain"
            />
          </li>
        ))}
        {files.map((file, index) => (
          <li key={`${file.name}-${file.size}-${index}`}>
            {previews[index] && (
              <img
                src={previews[index]}
                alt={`Preview of ${file.name}`}
                className="max-h-96 w-full rounded-md object-contain"
              />
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Object-URL previews, revoked when the list changes or the strip unmounts (the uploader's own pattern). */
function usePreviewUrls(files: File[]): string[] {
  const [urls, setUrls] = React.useState<string[]>([]);
  React.useEffect(() => {
    const next = files.map((file) => URL.createObjectURL(file));
    setUrls(next);
    return () => next.forEach((url) => URL.revokeObjectURL(url));
  }, [files]);
  return urls;
}
