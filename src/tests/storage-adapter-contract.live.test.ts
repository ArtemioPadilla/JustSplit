import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RelationalSupabaseAdapter } from '@/lib/data/relational-adapter';
import { schemaMap } from '@/lib/data/schema-map';
import { admin, cast, type Actor } from './rls/fixtures';
import {
  runStorageAdapterContractSuite,
  type ContractHarness,
} from './storage-adapter-contract.shared';

/**
 * Plan B5a: the real-adapter half of the contract suite. Runs ONLY against
 * `supabase start` (`npm run test:contract:live`; CI job "RLS & contract
 * (supabase start)", B2b/B5a) — excluded from `npm run test`/`npm run check`
 * (see `vitest.config.ts`), the same way the RLS suite is.
 *
 * Reuses `src/tests/rls/fixtures.ts` (the pre-existing exception to "nothing
 * outside src/lib/data/ imports @supabase/supabase-js/@cyber-eco/supabase")
 * for the authenticated actor client, instead of importing the SDK again
 * here. Every case is scoped to a single actor's own expense (`memberIds:
 * [actor.id]`), so the RLS membership mirror holds trivially (no friend or
 * group setup needed) — spec D10's insert policy for `expenses` with a null
 * `group_id` only requires every OTHER member to be an accepted friend, and
 * there is no other member here.
 */
let actor: Actor;
let cleanupCast: () => Promise<void>;

beforeAll(async () => {
  const c = await cast();
  actor = c.A;
  cleanupCast = c.cleanup;
});

afterAll(async () => {
  await cleanupCast();
});

function liveHarness(): ContractHarness {
  const adapter = new RelationalSupabaseAdapter(() => actor.db, { schemaMap });
  return {
    adapter,
    collection: 'expenses',
    makeExpense: (overrides = {}) => ({
      description: 'Tacos',
      amount: 100,
      currency: 'MXN',
      paidBy: actor.id,
      splitType: 'equal',
      splits: [{ userId: actor.id, amount: 100 }],
      date: '2026-09-28',
      memberIds: [actor.id],
      createdBy: actor.id,
      // No explicit createdAt: the live case proves the DB's own
      // `default now()` rehydrates as ISO, unlike the memory harness which
      // must simulate it with `adapter.serverTimestamp()`.
      ...overrides,
    }),
    makeGroup: (overrides = {}) => ({
      name: 'Group',
      type: 'friends',
      currency: 'MXN',
      // members[] must name exactly member_ids (expense_groups_members_match_ids, migration 018, B21a).
      members: [
        {
          userId: actor.id,
          displayName: 'Actor',
          role: 'admin',
          joinedAt: new Date().toISOString(),
        },
      ],
      totalExpenses: 0,
      memberIds: [actor.id],
      adminIds: [actor.id],
      createdBy: actor.id,
      ...overrides,
    }),
    makeEvent: (overrides = {}) => ({
      name: 'Trip',
      kind: 'event',
      memberIds: [actor.id],
      createdBy: actor.id,
      ...overrides,
    }),
    // Every case's row is `created_by = actor.id` — the service-role client
    // can delete them all in one shot after each case (mirrors
    // src/tests/rls/fixtures.ts's own cleanup-by-filter pattern).
    cleanup: async () => {
      await admin.from('expenses').delete().eq('created_by', actor.id);
      await admin.from('events').delete().eq('created_by', actor.id);
      await admin.from('expense_groups').delete().eq('created_by', actor.id);
    },
  };
}

runStorageAdapterContractSuite('real relational adapter (supabase start)', liveHarness);

describe('subscribeToQuery Realtime push (plan B5a acceptance: "updates when a second client inserts")', () => {
  it('re-emits when a SECOND client (the service-role admin connection) inserts a row the actor can see', async () => {
    const adapter = new RelationalSupabaseAdapter(() => actor.db, { schemaMap });
    const emissions: unknown[][] = [];
    const unsubscribe = adapter.subscribeToQuery<{ id: string }>(
      'expenses',
      [{ field: 'memberIds', operator: 'array-contains', value: actor.id }],
      (rows) => emissions.push(rows),
    );
    try {
      await vi.waitFor(() => expect(emissions.length).toBeGreaterThan(0), { timeout: 10_000 }); // initial fetch
      // The initial emission is a plain PostgREST fetch — it says nothing
      // about whether the Realtime channel's own `postgres_changes`
      // subscription has finished registering server-side yet. A short grace
      // period here (rather than a longer `vi.waitFor` timeout below) is
      // what actually cuts flakiness: writing immediately after the fetch
      // occasionally races the channel's SUBSCRIBED handshake.
      await new Promise((resolve) => setTimeout(resolve, 1000));

      const id = adapter.generateId('expenses');
      const { error } = await admin.from('expenses').insert({
        id,
        description: 'Second client taco',
        amount: 10,
        currency: 'MXN',
        paid_by: actor.id,
        split_type: 'equal',
        splits: [{ userId: actor.id, amount: 10 }],
        date: '2026-09-28',
        member_ids: [actor.id],
        created_by: actor.id,
      });
      expect(error).toBeNull();

      await vi.waitFor(
        () =>
          expect(
            emissions[emissions.length - 1]!.some((row) => (row as { id: string }).id === id),
          ).toBe(true),
        { timeout: 10_000 },
      );
    } finally {
      unsubscribe();
      await admin.from('expenses').delete().eq('created_by', actor.id);
    }
  });
});
