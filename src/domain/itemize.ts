import type { Item, ItemExtra } from '@/schemas/items';
import { DEFAULT_CURRENCY, decimalsFor } from './currency';

/**
 * Itemized expenses (F5 spec §3-§4): turns receipt lines plus tax/tip/service/
 * discount extras into the existing `exact` split. Everything is computed in
 * integers of the currency's smallest unit (cents, or whole yen and won:
 * `decimalsFor`, ADR 0020) and every distribution uses largest-remainder
 * rounding, so the splits sum to the receipt total exactly. Leftover units go
 * to the payer when they take part, otherwise to the largest share (same rule
 * as the equal split in `expenseSplitter.ts`). A share is never negative
 * (ADR 0018/0020): an equal discount larger than someone's items is refused.
 */

export interface ItemizedSplit {
  userId: string;
  amount: number;
}

export interface ItemizedSplits {
  splitType: 'exact';
  splits: ItemizedSplit[];
}

export interface Reconciliation {
  itemsTotal: number;
  extrasTotal: number;
  total: number;
  /** Receipt amount minus items + extras: positive when the items fall short. */
  difference: number;
}

export interface ShareExplanation {
  lines: { itemId: string; name: string; amount: number }[];
  itemsSubtotal: number;
  extras: { kind: ItemExtra['kind']; amount: number }[];
  total: number;
}

export class ItemizeMismatchError extends Error {
  constructor(
    readonly total: number,
    readonly amount: number,
    decimals = 2,
  ) {
    super(`Items and extras add up to ${total.toFixed(decimals)}, not ${amount.toFixed(decimals)}`);
    this.name = 'ItemizeMismatchError';
  }
}

/** An equal discount (or a hand-made extra) would leave someone owing less than nothing (ADR 0018, ADR 0020). */
export class ItemizeNegativeShareError extends Error {
  constructor(readonly userId: string) {
    super(
      `The discount would give ${userId} a negative share. Spread it in proportion to the items instead.`,
    );
    this.name = 'ItemizeNegativeShareError';
  }
}

/**
 * An item lists the same person twice. The schema refuses this; the domain throws rather than dedupes because
 * `['a','a']` could mean a typo or two portions, and guessing would silently change who owes what.
 */
export class ItemizeDuplicateUserError extends Error {
  constructor(
    readonly itemId: string,
    readonly userId: string,
  ) {
    super(
      `Item ${itemId} lists ${userId} more than once. Each person can be listed only once per item.`,
    );
    this.name = 'ItemizeDuplicateUserError';
  }
}

/** The final splits do not add up to the receipt: a defect upstream, never to be saved (defence in depth). */
export class ItemizeSplitSumError extends Error {
  constructor(
    readonly splitsTotalMinor: number,
    readonly amountMinor: number,
    decimals = 2,
  ) {
    super(
      `The splits add up to ${(splitsTotalMinor / 10 ** decimals).toFixed(decimals)}, not ${(amountMinor / 10 ** decimals).toFixed(decimals)}`,
    );
    this.name = 'ItemizeSplitSumError';
  }
}

/** An amount finer than the currency's smallest unit, e.g. half a yen (ADR 0020). */
export class ItemizeUnitError extends Error {
  constructor(readonly currency: string) {
    super(
      decimalsFor(currency) === 0
        ? `${currency} has no decimals. Use whole amounts.`
        : `${currency} amounts have at most ${decimalsFor(currency)} decimals.`,
    );
    this.name = 'ItemizeUnitError';
  }
}

const EPS = 1e-9;
/** Smallest units per major unit: 100 for cents, 1 for JPY/KRW. */
const scaleFor = (currency: string): number => 10 ** decimalsFor(currency);
const toMinor = (units: number, scale: number): number =>
  Math.round(units * scale + (units < 0 ? -EPS : EPS));
const toMajor = (minor: number, scale: number): number => minor / scale + 0; // `+ 0` normalises -0
const isWholeMinor = (units: number, scale: number): boolean =>
  Math.abs(units * scale - Math.round(units * scale)) < 1e-6;

interface Claimant {
  id: string;
  weight: number;
  /** Tie-break strength when remainders are equal: larger wins. */
  size: number;
}

/**
 * Largest-remainder allocation of a signed integer `total` over `claimants`.
 * Ties on the fractional part go to the payer, then the larger share, then
 * input order. Zero total weight falls back to equal weights.
 */
function allocate(total: number, claimants: Claimant[], payerId: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of claimants) out[c.id] = 0;
  if (claimants.length === 0 || total === 0) return out;

  const sign = total < 0 ? -1 : 1;
  const magnitude = Math.abs(total);
  const weightSum = claimants.reduce((s, c) => s + c.weight, 0);
  const weights = weightSum > 0 ? claimants.map((c) => c.weight) : claimants.map(() => 1);
  const denominator = weightSum > 0 ? weightSum : claimants.length;

  const rows = claimants.map((c, index) => {
    const exact = (magnitude * weights[index]!) / denominator;
    const floor = Math.floor(exact + EPS);
    return { c, index, floor, fraction: Math.max(0, exact - floor) };
  });
  let leftover = magnitude - rows.reduce((s, r) => s + r.floor, 0);

  const order = [...rows].sort((a, b) => {
    if (Math.abs(a.fraction - b.fraction) > 1e-7) return b.fraction - a.fraction;
    const aPayer = a.c.id === payerId ? 1 : 0;
    const bPayer = b.c.id === payerId ? 1 : 0;
    if (aPayer !== bPayer) return bPayer - aPayer;
    if (a.c.size !== b.c.size) return b.c.size - a.c.size;
    return a.index - b.index;
  });
  for (const r of order) {
    out[r.c.id] = r.floor + (leftover > 0 ? 1 : 0);
    if (leftover > 0) leftover -= 1;
  }
  return Object.fromEntries(Object.entries(out).map(([id, v]) => [id, v * sign]));
}

interface Breakdown {
  participants: string[];
  /** smallest units per item id per user */
  lines: Map<string, Record<string, number>>;
  subtotals: Record<string, number>;
  itemsTotal: number;
  /** signed smallest units per extra (same index as `extras`) per user */
  extraShares: Record<string, number>[];
  extraTotals: number[];
}

function extraMinor(extra: ItemExtra, itemsTotal: number, scale: number): number {
  const magnitude =
    extra.mode === 'percent'
      ? Math.round((itemsTotal * extra.value) / 100 + EPS)
      : toMinor(extra.value, scale);
  return extra.kind === 'discount' ? -magnitude : magnitude;
}

function breakdown(items: Item[], extras: ItemExtra[], payerId: string, scale: number): Breakdown {
  const participants: string[] = [];
  for (const it of items)
    for (const uid of it.userIds) if (!participants.includes(uid)) participants.push(uid);

  const subtotals: Record<string, number> = Object.fromEntries(participants.map((u) => [u, 0]));
  const lines = new Map<string, Record<string, number>>();
  let itemsTotal = 0;
  // Unrounded per-user claim over all lines: lets a leftover cent on one line
  // land on whoever carries the largest share overall.
  const claim: Record<string, number> = Object.fromEntries(participants.map((u) => [u, 0]));
  for (const it of items) {
    const w = it.userIds.map((id) => (it.shares ? (it.shares[id] ?? 0) : 1));
    const wSum = w.reduce((a, c) => a + c, 0);
    it.userIds.forEach((id, i) => {
      const minor = toMinor(it.amount, scale);
      claim[id] =
        (claim[id] ?? 0) + (wSum > 0 ? (minor * w[i]!) / wSum : minor / it.userIds.length);
    });
  }
  for (const it of items) {
    const minor = toMinor(it.amount, scale);
    itemsTotal += minor;
    const alloc = allocate(
      minor,
      it.userIds.map((id) => ({
        id,
        weight: it.shares ? (it.shares[id] ?? 0) : 1,
        size: claim[id] ?? 0,
      })),
      payerId,
    );
    lines.set(it.id, alloc);
    for (const [uid, c] of Object.entries(alloc)) subtotals[uid] = (subtotals[uid] ?? 0) + c;
  }

  const extraShares: Record<string, number>[] = [];
  const extraTotals: number[] = [];
  for (const extra of extras) {
    const total = extraMinor(extra, itemsTotal, scale);
    extraTotals.push(total);
    extraShares.push(
      allocate(
        total,
        participants.map((id) => ({
          id,
          weight: extra.distribution === 'equal' ? 1 : (subtotals[id] ?? 0),
          size: subtotals[id] ?? 0,
        })),
        payerId,
      ),
    );
  }
  return { participants, lines, subtotals, itemsTotal, extraShares, extraTotals };
}

/** Items and extras versus the receipt total, exact in the currency's smallest unit. */
export function reconcile(
  items: Item[],
  extras: ItemExtra[],
  amount: number,
  currency: string = DEFAULT_CURRENCY,
): Reconciliation {
  const scale = scaleFor(currency);
  const b = breakdown(items, extras, '', scale);
  const extrasTotal = b.extraTotals.reduce((s, c) => s + c, 0);
  const total = b.itemsTotal + extrasTotal;
  return {
    itemsTotal: toMajor(b.itemsTotal, scale),
    extrasTotal: toMajor(extrasTotal, scale),
    total: toMajor(total, scale),
    difference: toMajor(toMinor(amount, scale) - total, scale),
  };
}

/**
 * The "Split the difference equally" button: returns the extras with one more
 * fixed, equally distributed extra that closes the gap (a service charge when
 * the items fall short, a discount when they overshoot). A match changes nothing.
 */
export function splitDifferenceEqually(
  items: Item[],
  extras: ItemExtra[],
  amount: number,
  currency: string = DEFAULT_CURRENCY,
): ItemExtra[] {
  const { difference } = reconcile(items, extras, amount, currency);
  if (difference === 0) return [...extras];
  return [
    ...extras,
    {
      kind: difference > 0 ? 'service' : 'discount',
      mode: 'amount',
      value: Math.abs(difference),
      distribution: 'equal',
    },
  ];
}

/**
 * Materialises the `exact` splits in `currency`'s smallest unit. Throws `ItemizeUnitError` for an amount finer
 * than that unit, `ItemizeMismatchError` unless items + extras equal `amount`, and `ItemizeNegativeShareError`
 * when a share would be negative, `ItemizeDuplicateUserError` for a repeated userId on an item, and
 * `ItemizeSplitSumError` unless the final splits sum exactly to `amount`.
 */
export function itemsToSplits(
  items: Item[],
  extras: ItemExtra[],
  amount: number,
  payerId: string,
  currency: string = DEFAULT_CURRENCY,
): ItemizedSplits {
  const scale = scaleFor(currency);
  for (const it of items) {
    const seen = new Set<string>();
    for (const uid of it.userIds) {
      if (seen.has(uid)) throw new ItemizeDuplicateUserError(it.id, uid);
      seen.add(uid);
    }
  }
  const fixedAmounts = [
    amount,
    ...items.map((it) => it.amount),
    ...extras.filter((e) => e.mode === 'amount').map((e) => e.value),
  ];
  if (!fixedAmounts.every((value) => isWholeMinor(value, scale)))
    throw new ItemizeUnitError(currency);

  const b = breakdown(items, extras, payerId, scale);
  const total = b.itemsTotal + b.extraTotals.reduce((s, c) => s + c, 0);
  if (total !== toMinor(amount, scale))
    throw new ItemizeMismatchError(toMajor(total, scale), amount, decimalsFor(currency));

  let splitsMinor = 0;
  const splits = b.participants.map((userId) => {
    const minor =
      (b.subtotals[userId] ?? 0) + b.extraShares.reduce((s, share) => s + (share[userId] ?? 0), 0);
    if (minor < 0) throw new ItemizeNegativeShareError(userId);
    splitsMinor += minor;
    return { userId, amount: toMajor(minor, scale) };
  });
  // Always check the allocated splits, not the item totals: no bug elsewhere may silently lose or create units.
  if (splitsMinor !== toMinor(amount, scale)) {
    throw new ItemizeSplitSumError(splitsMinor, toMinor(amount, scale), decimalsFor(currency));
  }
  return { splitType: 'exact', splits };
}

/**
 * How one person's share was computed. Pass the payer to match `itemsToSplits`
 * to the cent (leftover cents depend on it).
 */
export function explainShare(
  items: Item[],
  extras: ItemExtra[],
  uid: string,
  payerId = '',
  currency: string = DEFAULT_CURRENCY,
): ShareExplanation {
  const scale = scaleFor(currency);
  const b = breakdown(items, extras, payerId, scale);
  const lines = items.flatMap((it) => {
    const minor = b.lines.get(it.id)?.[uid] ?? 0;
    return it.userIds.includes(uid)
      ? [{ itemId: it.id, name: it.name, amount: toMajor(minor, scale) }]
      : [];
  });
  const extraLines = extras.map((e, i) => ({
    kind: e.kind,
    amount: toMajor(b.extraShares[i]?.[uid] ?? 0, scale),
  }));
  const total =
    (b.subtotals[uid] ?? 0) + extraLines.reduce((s, e) => s + toMinor(e.amount, scale), 0);
  return {
    lines,
    itemsSubtotal: toMajor(b.subtotals[uid] ?? 0, scale),
    extras: extraLines,
    total: toMajor(total, scale),
  };
}
