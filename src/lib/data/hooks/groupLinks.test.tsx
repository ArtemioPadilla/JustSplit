// @vitest-environment jsdom
import * as React from 'react';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * F2c: the group-link hooks are thin wrappers over the repo. These prove the wiring: the list lives under
 * the `['invites']` prefix (so create and turn-off, which invalidate that prefix, refresh it), it is
 * persisted and always asked again on mount, it is off until the viewer is known to be an admin, and creating
 * a link never puts the code into the cache.
 */
const invitesRepo = vi.hoisted(() => ({
  listGroupLinks: vi.fn(async (_groupId: string) => [{ id: 'l1' }]),
  createGroupLink: vi.fn(async (_groupId: string, _input: unknown) => ({
    invite: { id: 'l2' },
    code: 'K7QM-2XRA-9FJD-TW4P',
    link: 'https://example.test/join/#invite=K7QM-2XRA-9FJD-TW4P',
  })),
}));
vi.mock('../repos/invites', () => invitesRepo);

import { useCreateGroupLink } from './useCreateGroupLink';
import { groupLinksKey, useGroupLinks } from './useGroupLinks';

const setup = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
};

afterEach(() => vi.clearAllMocks());

describe('useGroupLinks', () => {
  it('reads the links of one group, under the invites prefix', async () => {
    const { client, wrapper } = setup();
    const { result } = renderHook(() => useGroupLinks('g1', true), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual([{ id: 'l1' }]));
    expect(invitesRepo.listGroupLinks).toHaveBeenCalledWith('g1');
    expect(groupLinksKey('g1')[0]).toBe('invites');
    const query = client.getQueryCache().find({ queryKey: groupLinksKey('g1') });
    expect(query?.meta).toEqual({ persist: true });
    expect(query?.observers[0]?.options).toMatchObject({
      staleTime: 0,
      refetchOnMount: 'always',
    });
  });

  it('does not ask at all for someone who is not an admin', () => {
    const { wrapper } = setup();
    renderHook(() => useGroupLinks('g1', false), { wrapper });
    expect(invitesRepo.listGroupLinks).not.toHaveBeenCalled();
  });
});

describe('useCreateGroupLink', () => {
  it('creates the link, refreshes the invites prefix and caches no code', async () => {
    const { client, wrapper } = setup();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useCreateGroupLink(), { wrapper });
    let created: unknown;
    await act(async () => {
      created = await result.current.mutateAsync({
        groupId: 'g1',
        input: { expiresInDays: 7, maxUses: 10 },
      });
    });
    expect(invitesRepo.createGroupLink).toHaveBeenCalledWith('g1', {
      expiresInDays: 7,
      maxUses: 10,
    });
    expect(created).toMatchObject({ code: 'K7QM-2XRA-9FJD-TW4P' });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['invites'] });
    expect(
      JSON.stringify(
        client
          .getQueryCache()
          .getAll()
          .map((q) => q.state.data),
      ),
    ).not.toContain('K7QM');
  });
});
