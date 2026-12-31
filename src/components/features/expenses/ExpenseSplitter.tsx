import * as React from 'react';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { cn } from '@/lib/utils';
import type { SplitType } from '@/schemas/expense';
import { decimalsFor } from '@/domain/currency';
import { validateSplit, type Shares } from '@/domain/expenseSplitter';

export interface ExpenseSplitterProps {
  splitType: SplitType;
  onSplitTypeChange: (type: SplitType) => void;
  /** Everyone the amount is split among — NOT necessarily including the payer (spec D10). */
  participantIds: string[];
  amount: number;
  /** `exact`: dollar amounts. `percentage`: percentages. Ignored for `equal`. Keyed by participant id. */
  shares: Shares;
  onSharesChange: (shares: Shares) => void;
  names: Record<string, string>;
  /**
   * False while the participants are still being resolved (nobody is selected yet because a query has not
   * answered). The status region stays in the document but empty, so a validation sentence is never announced
   * for a state the person did not cause, and the first real sentence is spoken into a region that was already
   * there (plan B19d). Defaults to true: every other caller is unchanged.
   */
  ready?: boolean;
  /** The expense's currency code: prefixes exact shares and names the unit in the status sentence. Defaults to USD. */
  currency?: string;
  /**
   * "By item" (F5b): offered only when the caller handles it. The stored `splitType` stays `exact`; the caller
   * materialises the splits from the items. While it is on, the shares list and the balance status give way to
   * `itemsEditor` (the editor reports its own state), so there is one live region, not two.
   */
  byItem?: boolean;
  onByItemChange?: (byItem: boolean) => void;
  /** The By item editor. Kept mounted but hidden while another method is chosen, so typed lines survive a mis-tap. */
  itemsEditor?: React.ReactNode;
}

type SplitMethod = SplitType | 'items';

const SPLIT_TYPE_OPTIONS: { value: SplitMethod; label: string }[] = [
  { value: 'equal', label: 'Split equally' },
  { value: 'exact', label: 'Exact amounts' },
  { value: 'percentage', label: 'Percentage' },
  { value: 'items', label: 'By item' },
];

/**
 * The expense form's split editor (plan B10, spec D10). Edits SHARES only —
 * `materializeSplits` (`domain/expenseCalculator.ts`, via this file's own
 * `domain/expenseSplitter.ts#buildSplits` wrapper) is the only writer of
 * `Expense.splits[].amount`; this component never computes a final amount
 * itself beyond the live "remaining/over" status it shows while editing.
 *
 * Accessible: every share input is labeled by the participant's name (never
 * a bare "Amount"), and the sum state is announced through a single
 * `role="status" aria-live="polite"` region — never color alone.
 */
export function ExpenseSplitter({
  splitType,
  onSplitTypeChange,
  participantIds,
  amount,
  shares,
  onSharesChange,
  names,
  ready = true,
  currency = 'USD',
  byItem = false,
  onByItemChange,
  itemsEditor,
}: ExpenseSplitterProps) {
  const options = onByItemChange
    ? SPLIT_TYPE_OPTIONS
    : SPLIT_TYPE_OPTIONS.filter((option) => option.value !== 'items');
  const validation = validateSplit(splitType, amount, participantIds, shares, currency);

  function handleMethodChange(value: SplitMethod) {
    if (value === 'items') {
      onByItemChange?.(true);
      return;
    }
    if (byItem) onByItemChange?.(false);
    onSplitTypeChange(value);
  }

  function handleShareChange(id: string, raw: string) {
    const parsed = raw === '' ? 0 : Number(raw);
    // A cleared field is a zero share; a negative or non-finite value is kept as typed so the status line says
    // why it cannot be saved instead of silently changing what the person typed.
    onSharesChange({ ...shares, [id]: Number.isNaN(parsed) ? 0 : parsed });
  }

  return (
    <div className="flex flex-col gap-4">
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium text-foreground">Split method</legend>
        {/* Wraps: three options in one non-wrapping row are wider than a 375px card (plan A7). */}
        <RadioGroup
          value={byItem ? 'items' : splitType}
          onValueChange={(value) => handleMethodChange(value as SplitMethod)}
          className="flex flex-wrap gap-x-4 gap-y-2"
        >
          {options.map((option) => (
            <label
              key={option.value}
              className="flex cursor-pointer items-center gap-2 text-sm text-foreground"
            >
              <RadioGroupItem value={option.value} aria-label={option.label} />
              {option.label}
            </label>
          ))}
        </RadioGroup>
      </fieldset>

      {itemsEditor && <div hidden={!byItem}>{itemsEditor}</div>}

      {!byItem && splitType !== 'equal' && (
        <ul className="flex flex-col gap-2">
          {participantIds.map((id) => (
            <li key={id} className="flex items-center justify-between gap-2">
              <label htmlFor={`expense-splitter-share-${id}`} className="text-sm text-foreground">
                {names[id] ?? 'Unknown'}
              </label>
              <div className="flex items-center gap-1">
                {splitType === 'exact' && (
                  <span className="text-sm text-muted-foreground">{currency}</span>
                )}
                <input
                  id={`expense-splitter-share-${id}`}
                  type="number"
                  min={0}
                  step={splitType === 'percentage' ? 0.01 : 1 / 10 ** decimalsFor(currency)}
                  inputMode="decimal"
                  value={shares[id] ?? ''}
                  onChange={(e) => handleShareChange(id, e.target.value)}
                  aria-label={`${names[id] ?? 'Unknown'}'s share`}
                  className="h-9 w-24 rounded-md border border-input bg-background px-2 text-right text-sm tabular-nums focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-ring"
                />
                {splitType === 'percentage' && (
                  <span className="text-sm text-muted-foreground">%</span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {!byItem && (
        <p
          role="status"
          aria-live="polite"
          className={cn(
            'text-sm',
            validation.valid ? 'text-muted-foreground' : 'font-medium text-destructive',
          )}
        >
          {!ready
            ? null
            : validation.valid
              ? splitType === 'equal'
                ? `Balanced — split evenly among ${participantIds.length} participant${participantIds.length === 1 ? '' : 's'}.`
                : 'Split is balanced.'
              : validation.message}
        </p>
      )}
    </div>
  );
}
