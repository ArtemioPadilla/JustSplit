import type { Item, ItemExtra } from '@/schemas/items';

/**
 * Itemized expenses (F5 spec §3-§4): turns receipt lines plus tax/tip/service/
 * discount extras into the existing `exact` split. Everything is computed in
 * integer cents and every distribution uses largest-remainder rounding, so
 * the splits sum to the receipt total exactly. Leftover cents go to the payer
 * when they take part, otherwise to the largest share (same rule as the equal
 * split in `expenseSplitter.ts`).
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
  ) {
    super(`Items and extras add up to ${total.toFixed(2)}, not ${amount.toFixed(2)}`);
    this.name = 'ItemizeMismatchError';
  }
}

const EPS = 1e-9;
const toCents = (units: number): number => Math.round(units * 100 + (units < 0 ? -EPS : EPS));
const toUnits = (cents: number): number => cents / 100 + 0; // `+ 0` normalises -0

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
  /** cents per item id per user */
  lines: Map<string, Record<string, number>>;
  subtotals: Record<string, number>;
  itemsTotal: number;
  /** signed cents per extra (same index as `extras`) per user */
  extraShares: Record<string, number>[];
  extraTotals: number[];
}

function extraCents(extra: ItemExtra, itemsTotal: number): number {
  const magnitude =
    extra.mode === 'percent' ? Math.round((itemsTotal * extra.value) / 100 + EPS) : toCents(extra.value);
  return extra.kind === 'discount' ? -magnitude : magnitude;
}

function breakdown(items: Item[], extras: ItemExtra[], payerId: string): Breakdown {
  const participants: string[] = [];
  for (const it of items) for (const uid of it.userIds) if (!participants.includes(uid)) participants.push(uid);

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
      claim[id] = (claim[id] ?? 0) + (wSum > 0 ? (toCents(it.amount) * w[i]!) / wSum : toCents(it.amount) / it.userIds.length);
    });
  }
  for (const it of items) {
    const cents = toCents(it.amount);
    itemsTotal += cents;
    const alloc = allocate(
      cents,
      it.userIds.map((id) => ({ id, weight: it.shares ? (it.shares[id] ?? 0) : 1, size: claim[id] ?? 0 })),
      payerId,
    );
    lines.set(it.id, alloc);
    for (const [uid, c] of Object.entries(alloc)) subtotals[uid] = (subtotals[uid] ?? 0) + c;
  }

  const extraShares: Record<string, number>[] = [];
  const extraTotals: number[] = [];
  for (const extra of extras) {
    const total = extraCents(extra, itemsTotal);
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

/** Items and extras versus the receipt total, in cent-exact unit numbers. */
export function reconcile(items: Item[], extras: ItemExtra[], amount: number): Reconciliation {
  const b = breakdown(items, extras, '');
  const extrasTotal = b.extraTotals.reduce((s, c) => s + c, 0);
  const total = b.itemsTotal + extrasTotal;
  return {
    itemsTotal: toUnits(b.itemsTotal),
    extrasTotal: toUnits(extrasTotal),
    total: toUnits(total),
    difference: toUnits(toCents(amount) - total),
  };
}

/**
 * The "Split the difference equally" button: returns the extras with one more
 * fixed, equally distributed extra that closes the gap (a service charge when
 * the items fall short, a discount when they overshoot). A match changes nothing.
 */
export function splitDifferenceEqually(items: Item[], extras: ItemExtra[], amount: number): ItemExtra[] {
  const { difference } = reconcile(items, extras, amount);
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

/** Materialises the `exact` splits; throws `ItemizeMismatchError` unless items + extras equal `amount`. */
export function itemsToSplits(items: Item[], extras: ItemExtra[], amount: number, payerId: string): ItemizedSplits {
  const b = breakdown(items, extras, payerId);
  const total = b.itemsTotal + b.extraTotals.reduce((s, c) => s + c, 0);
  if (total !== toCents(amount)) throw new ItemizeMismatchError(toUnits(total), amount);

  const splits = b.participants.map((userId) => {
    const cents = (b.subtotals[userId] ?? 0) + b.extraShares.reduce((s, share) => s + (share[userId] ?? 0), 0);
    return { userId, amount: toUnits(cents) };
  });
  return { splitType: 'exact', splits };
}

/**
 * How one person's share was computed. Pass the payer to match `itemsToSplits`
 * to the cent (leftover cents depend on it).
 */
export function explainShare(items: Item[], extras: ItemExtra[], uid: string, payerId = ''): ShareExplanation {
  const b = breakdown(items, extras, payerId);
  const lines = items.flatMap((it) => {
    const cents = b.lines.get(it.id)?.[uid] ?? 0;
    return it.userIds.includes(uid) ? [{ itemId: it.id, name: it.name, amount: toUnits(cents) }] : [];
  });
  const extraLines = extras.map((e, i) => ({ kind: e.kind, amount: toUnits(b.extraShares[i]?.[uid] ?? 0) }));
  const total = (b.subtotals[uid] ?? 0) + extraLines.reduce((s, e) => s + toCents(e.amount), 0);
  return { lines, itemsSubtotal: toUnits(b.subtotals[uid] ?? 0), extras: extraLines, total: toUnits(total) };
}
