import type { ExpenseSplit } from '@/schemas/expense';
import type { Item, ItemExtra } from '@/schemas/items';

/**
 * What the By item editor tells the expense form (F5b). Kept in its own tiny, type-and-constant module so the form
 * can name the contract without importing the editor or the itemize maths, which stay behind the lazy boundary
 * (`src/tests/lazy-boundaries.test.ts`).
 */
export type ItemizedResult =
  | {
      ok: true;
      items: Item[];
      extras: ItemExtra[];
      /** The `exact` splits materialised from the items; the only thing balances read. */
      splits: ExpenseSplit[];
    }
  | {
      ok: false;
      /** One sentence for the Save button's description: why saving is blocked. */
      reason: string;
      /** True when the only problem is that items + extras differ from the receipt total. */
      mismatch: boolean;
    };

/** The id of the mismatch sentence; the receipt total field is `aria-describedby` it while it is shown. */
export const ITEMIZED_MISMATCH_ID = 'itemized-mismatch';

export const EXTRA_KIND_LABELS: Record<ItemExtra['kind'], string> = {
  tax: 'Tax',
  tip: 'Tip',
  service: 'Service',
  discount: 'Discount',
};
