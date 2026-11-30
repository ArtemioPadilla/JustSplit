import type { Item, ItemExtra } from '@/schemas/items';

/**
 * The friends-dinner fixture of the F5 spec (§3, §9): a shared pizza, wine for two, one dessert and 10 %
 * service shared in proportion. Fictional people. Used by the tests and by /showcase, so the three agree.
 * Per person: Ana 18.70, Beto 18.70, Caro 11.55, Dana 3.30; total 52.25.
 */
export const DINNER_NAMES: Record<string, string> = {
  u1: 'Ana',
  u2: 'Beto',
  u3: 'Caro',
  u4: 'Dana',
};

export const DINNER_ITEMS: Item[] = [
  { id: 'margherita', name: 'Margherita', amount: 12, userIds: ['u1', 'u2', 'u3', 'u4'] },
  { id: 'wine', name: 'Wine', amount: 28, userIds: ['u1', 'u2'] },
  { id: 'tiramisu', name: 'Tiramisu', amount: 7.5, userIds: ['u3'] },
];

export const DINNER_EXTRAS: ItemExtra[] = [
  { kind: 'service', mode: 'percent', value: 10, distribution: 'proportional' },
];

export const DINNER_TOTAL = 52.25;

export const DINNER_SPLITS = [
  { userId: 'u1', amount: 18.7 },
  { userId: 'u2', amount: 18.7 },
  { userId: 'u3', amount: 11.55 },
  { userId: 'u4', amount: 3.3 },
];
