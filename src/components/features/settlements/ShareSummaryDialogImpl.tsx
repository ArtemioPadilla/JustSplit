import * as React from 'react';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { parseCalendarDate } from '@/domain/dates';
import { BALANCE_TOLERANCE } from '@/domain/ledger';
import type { PairwiseSuggestion } from '@/domain/settlements';
import { buildOwedNote, buildReminder, buildScopeSummary } from '@/domain/shareText';
import { createDisposer, type Disposer } from '@/lib/disposer';
import { markReminded, readRemindedOn } from '@/lib/reminder-cooldown';
import { staticSubscribe, useClientPreference } from '@/lib/use-client-preference';
import { useCanWrite } from '@/lib/use-can-write';
import { cn } from '@/lib/utils';
import { notifyError, notifySuccess } from '@/stores/notifications';
import { pairAmount, type ScopeFigures, type ShareContext } from './share-scope';

type Tone = 'friendly' | 'neutral';

type CommonProps = ShareContext & {
  /** The signed-in user; only ever a party of `pair`. */
  viewerId: string;
  /** uid -> display name, as the page already loaded them. */
  names: Readonly<Record<string, string>>;
  triggerLabel: string;
  triggerAriaLabel?: string;
  triggerVariant?: 'default' | 'outline' | 'ghost';
  triggerSize?: 'default' | 'sm';
};

export type ShareSummaryDialogProps = (
  { kind: 'scope'; figures: ScopeFigures } | { kind: 'reminder' | 'owed'; pair: PairwiseSuggestion }
) &
  CommonProps;

const hasShare = (): boolean => typeof navigator !== 'undefined' && 'share' in navigator;

function localeNow(): string {
  return (typeof navigator !== 'undefined' && navigator.language) || 'en';
}

function dialogTitle(props: ShareSummaryDialogProps): string {
  if (props.kind === 'scope') return `Share ${props.title} summary`;
  if (props.kind === 'owed') return 'Share what I owe';
  return `Remind ${props.names[props.pair.fromUser] ?? 'them'}`;
}

/**
 * The real share dialog, loaded on first use by the light shell (`ShareSummaryDialog.tsx`,
 * plan B19b); nothing else imports this file. Preview first (spec §3.2 direction A): the message
 * exactly as it will be sent, three conservative options, an edit step, then Share… (the OS share
 * sheet) or Copy message. JustSplit sends nothing: no server, no link, no tracking. No write goes
 * to Supabase; every number comes from the page that opened this dialog.
 */
export function ShareSummaryDialogImpl(props: ShareSummaryDialogProps & { defaultOpen?: boolean }) {
  const [open, setOpen] = React.useState(props.defaultOpen ?? false);
  const [tone, setTone] = React.useState<Tone>('friendly');
  const [includeExpenses, setIncludeExpenses] = React.useState(false);
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState('');
  // Feature-detected AFTER hydration (useClientPreference): server and first render say "Copy".
  const canShare = useClientPreference(hasShare, false, staticSubscribe);
  const { canWrite } = useCanWrite();
  const offline = !canWrite;
  const locale = React.useMemo(() => localeNow(), []);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const previewRef = React.useRef<HTMLDivElement>(null);

  const { names, viewerId, scopeKey, currency } = props;
  const debtorId = props.kind === 'reminder' ? props.pair.fromUser : null;
  const debtorName = debtorId ? (names[debtorId] ?? 'them') : '';
  // Read once, when the dialog mounts (the shell mounts it on first open, client side only): the stored
  // date is device state. Sharing a reminder refreshes it below.
  const [remindedOn, setRemindedOn] = React.useState<string | null>(() =>
    debtorId ? readRemindedOn(scopeKey, debtorId) : null,
  );

  // A query that never recorded a time falls back to when this dialog mounted, never to a render-time clock.
  const [mountedAt] = React.useState(() => Date.now());
  const asOf = React.useMemo(
    () => new Date(props.dataUpdatedAt > 0 ? props.dataUpdatedAt : mountedAt),
    [props.dataUpdatedAt, mountedAt],
  );
  // Offline counts as stale: a summary is never presented as current when the cache cannot be refreshed.
  const stale = props.stale || offline;

  const generated = React.useMemo(() => {
    if (props.kind === 'scope') {
      const { figures } = props;
      return buildScopeSummary({
        locale,
        title: props.title,
        asOf,
        total: figures.total,
        expenseCount: figures.expenseCount,
        currency,
        suggestions: figures.suggestions,
        balances: figures.balances,
        names,
        includeExpenses: includeExpenses ? figures.expenses : undefined,
        partial: props.partial,
        stale,
      });
    }
    const { amount, currency: debtCurrency } = pairAmount(props.pair, currency);
    if (props.kind === 'reminder') {
      return buildReminder({
        locale,
        debtorName: names[props.pair.fromUser] ?? 'there',
        creditorName: names[viewerId] ?? 'me',
        amount,
        currency: debtCurrency,
        scopeTitle: props.title,
        tone,
        asOf,
      });
    }
    return buildOwedNote({
      locale,
      creditorName: names[props.pair.toUser],
      amount,
      currency: debtCurrency,
      scopeTitle: props.title,
      asOf,
    });
  }, [props, locale, asOf, currency, names, includeExpenses, stale, tone, viewerId]);

  // The sent text is the previewed text, or the person's own edit, verbatim. Nothing is stored.
  const text = editing ? draft : generated;
  const locked = editing;

  function afterShared() {
    if (!debtorId) return;
    markReminded(scopeKey, debtorId);
    setRemindedOn(readRemindedOn(scopeKey, debtorId));
  }

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      notifyError("Couldn't copy the message", {
        description: 'Select the text and copy it by hand.',
      });
      return;
    }
    // The ONE announcement: the shared polite toast region, never a live region of this dialog's own.
    notifySuccess('Message copied');
    afterShared();
  }

  async function send(): Promise<void> {
    if (!canShare) return copy();
    try {
      await navigator.share({ title: props.title, text });
    } catch (error) {
      // Dismissing the share sheet is a choice, not a failure.
      if (error instanceof DOMException && error.name === 'AbortError') return;
      return copy();
    }
    afterShared();
  }

  // Torn down on unmount: an `afterprint` that never fires (dialog closed, route left) must not leave
  // a listener on `window` that later clears an attribute some other print owns.
  const printDisposer = React.useRef<Disposer | null>(null);
  React.useEffect(() => {
    return () => {
      printDisposer.current?.dispose();
      printDisposer.current = null;
      document.documentElement.removeAttribute('data-printing-summary');
    };
  }, []);

  function printSummary() {
    const root = document.documentElement;
    // The print stylesheet shows only `[data-print-summary]` while this attribute is set.
    root.setAttribute('data-printing-summary', '');
    printDisposer.current?.dispose();
    const d = createDisposer();
    printDisposer.current = d;
    const clear = () => {
      root.removeAttribute('data-printing-summary');
      d.dispose();
      if (printDisposer.current === d) printDisposer.current = null;
    };
    d.on(window, 'afterprint', clear, { once: true });
    try {
      window.print();
    } finally {
      // Browsers that block in print() are done here; the others clear on `afterprint`.
      if (typeof window.matchMedia !== 'function' || !window.matchMedia('print').matches) clear();
    }
  }

  const remindedLabel = remindedOn
    ? new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(
        parseCalendarDate(remindedOn),
      )
    : null;
  const asOfTime = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(
    asOf,
  );

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        ref={triggerRef}
        aria-label={props.triggerAriaLabel}
        className={cn(
          buttonVariants({ variant: props.triggerVariant ?? 'outline', size: props.triggerSize }),
        )}
      >
        {props.triggerLabel}
      </DialogTrigger>
      <DialogContent
        initialFocus={previewRef}
        finalFocus={triggerRef}
        className="max-h-[calc(100dvh-1rem)] overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle>{dialogTitle(props)}</DialogTitle>
          <DialogDescription>
            Anyone you send this to can read these names and amounts.
          </DialogDescription>
          <p className="text-sm text-muted-foreground">
            JustSplit sends nothing. You pick who gets it, in your own messaging app.
          </p>
        </DialogHeader>

        {stale && (
          <p className="text-sm text-muted-foreground">
            Balances as of {asOfTime}
            {offline ? ' (offline)' : ''}.
          </p>
        )}

        {editing ? (
          <div className="flex flex-col gap-2">
            <Label htmlFor="share-message">Message</Label>
            <Textarea
              id="share-message"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              rows={9}
              className="font-mono text-sm"
            />
          </div>
        ) : (
          <div
            ref={previewRef}
            role="region"
            aria-label="Message preview"
            // The same documented exception as the exchange-rate ticker: a scrollable region needs
            // tabIndex={0} so keyboard users can read it (axe scrollable-region-focusable, WCAG 2.1.1),
            // and the spec (§6) makes the preview a focusable region for screen-reader line-by-line reading.
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            tabIndex={0}
            className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted p-3 text-sm text-foreground"
          >
            {generated}
          </div>
        )}

        {locked && (
          <p id="share-options-locked" className="text-xs text-muted-foreground">
            The options are locked while you edit the message. Choose &ldquo;Use suggested
            text&rdquo; to start over.
          </p>
        )}

        {props.kind === 'scope' && (
          <div className="flex items-center gap-3">
            <Switch
              aria-labelledby="share-include-expenses-label"
              checked={includeExpenses}
              aria-disabled={locked || undefined}
              aria-describedby={locked ? 'share-options-locked' : undefined}
              onCheckedChange={(next) => {
                if (!locked) setIncludeExpenses(next);
              }}
            />
            <span id="share-include-expenses-label" className="text-sm font-medium text-foreground">
              Include each expense
            </span>
          </div>
        )}

        {props.kind === 'reminder' && (
          <div className="flex flex-col gap-2">
            <p id="share-tone-label" className="text-sm font-medium text-foreground">
              Tone
            </p>
            <RadioGroup
              aria-labelledby="share-tone-label"
              aria-describedby={locked ? 'share-options-locked' : undefined}
              value={tone}
              onValueChange={(next) => {
                if (!locked) setTone(next as Tone);
              }}
              className="flex flex-row gap-6"
            >
              {(
                [
                  ['friendly', 'Friendly'],
                  ['neutral', 'Neutral'],
                ] as const
              ).map(([value, label]) => (
                <div key={value} className="flex items-center gap-2">
                  <RadioGroupItem value={value} id={`share-tone-${value}`} aria-label={label} />
                  <Label htmlFor={`share-tone-${value}`}>{label}</Label>
                </div>
              ))}
            </RadioGroup>
          </div>
        )}

        {remindedLabel && (
          <p className="text-sm text-muted-foreground">
            You reminded {debtorName} on {remindedLabel}.
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => {
              if (editing) {
                setEditing(false);
              } else {
                setDraft(generated);
                setEditing(true);
              }
            }}
          >
            {editing ? 'Use suggested text' : 'Edit message'}
          </Button>
          <Button type="button" variant="outline" className="min-h-11" onClick={printSummary}>
            Print / Save as PDF
          </Button>
        </div>

        <DialogFooter className="sticky bottom-0 -mx-6 -mb-6 gap-2 border-t border-border bg-background px-6 py-4">
          <DialogClose className={cn(buttonVariants({ variant: 'outline' }), 'min-h-11')}>
            Cancel
          </DialogClose>
          <Button type="button" className="min-h-11" onClick={() => void send()}>
            {canShare ? 'Share…' : 'Copy message'}
          </Button>
        </DialogFooter>

        <PrintSummary props={props} text={generated} locale={locale} asOf={asOf} stale={stale} />
      </DialogContent>
    </Dialog>
  );
}

/**
 * The summary as the print stylesheet shows it (`@media print` in `global.css`): real headings
 * and tables with `<th scope>`, so "Save as PDF" is tagged. Hidden on screen (`display: none`),
 * so a screen reader never meets it twice.
 */
function PrintSummary({
  props,
  text,
  locale,
  asOf,
  stale,
}: {
  props: ShareSummaryDialogProps;
  text: string;
  locale: string;
  asOf: Date;
  stale: boolean;
}) {
  const { names, currency } = props;
  const nameOf = (uid: string) => names[uid] ?? 'Someone';
  const amountOf = (amount: number, code: string) =>
    new Intl.NumberFormat(locale, {
      minimumFractionDigits: code === 'JPY' || code === 'KRW' ? 0 : 2,
      maximumFractionDigits: code === 'JPY' || code === 'KRW' ? 0 : 2,
    }).format(amount) + ` ${code}`;
  const when = stale
    ? new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(asOf)
    : new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric' }).format(
        asOf,
      );

  if (props.kind !== 'scope') {
    const { amount, currency: debtCurrency } = pairAmount(props.pair, currency);
    return (
      <div data-print-summary="" className="share-print-summary">
        <h1>{props.title}</h1>
        <p>As of {when}</p>
        <h2>{props.kind === 'reminder' ? 'Reminder' : 'What I owe'}</h2>
        <table>
          <thead>
            <tr>
              <th scope="col">From</th>
              <th scope="col">To</th>
              <th scope="col">Amount</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">{nameOf(props.pair.fromUser)}</th>
              <td>{nameOf(props.pair.toUser)}</td>
              <td>{amountOf(amount, debtCurrency)}</td>
            </tr>
          </tbody>
        </table>
        <p>{text}</p>
        <p>Shared from JustSplit</p>
      </div>
    );
  }

  const { figures } = props;
  const payments = figures.suggestions.filter((s) => s.amount >= BALANCE_TOLERANCE);
  const balanceRows = Object.entries(figures.balances).filter(
    ([, amount]) => Math.abs(amount) >= BALANCE_TOLERANCE,
  );
  return (
    <div data-print-summary="" className="share-print-summary">
      <h1>{props.title}, settling up</h1>
      <p>
        As of {when}. Total spent: {amountOf(figures.total, currency)} across {figures.expenseCount}{' '}
        {figures.expenseCount === 1 ? 'expense' : 'expenses'}.
      </p>
      {payments.length === 0 && balanceRows.length === 0 ? (
        <p>Everyone is settled up.</p>
      ) : (
        <>
          <h2>Suggested payments</h2>
          <table>
            <thead>
              <tr>
                <th scope="col">From</th>
                <th scope="col">To</th>
                <th scope="col">Amount</th>
              </tr>
            </thead>
            <tbody>
              {payments.map((s) => {
                const { amount, currency: code } = pairAmount(s, currency);
                return (
                  <tr key={`${s.fromUser}:${s.toUser}`}>
                    <th scope="row">{nameOf(s.fromUser)}</th>
                    <td>{nameOf(s.toUser)}</td>
                    <td>{amountOf(amount, code)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <h2>Balances</h2>
          <table>
            <thead>
              <tr>
                <th scope="col">Person</th>
                <th scope="col">Balance</th>
              </tr>
            </thead>
            <tbody>
              {balanceRows.map(([uid, amount]) => (
                <tr key={uid}>
                  <th scope="row">{nameOf(uid)}</th>
                  <td>
                    {amount > 0 ? '+' : '−'}
                    {amountOf(Math.abs(amount), currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <p>Shared from JustSplit</p>
    </div>
  );
}
