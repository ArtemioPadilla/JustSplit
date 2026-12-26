// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@cyber-eco/types';
import { $profile, $user } from '@/stores/session';

/** ADR 0034: on the hub backend, group links are single-use hub invites carried in `#hub=…`. */
const { hubAdapter } = vi.hoisted(() => ({
  hubAdapter: {
    createInvite: vi.fn(async () => ({
      inviteId: 'inv-1',
      token: 'Tok_en-0123456789abcdef',
      expiresAt: '2026-12-31T00:00:00.000Z',
    })),
    joinWithToken: vi.fn(async (token: string) =>
      token === 'Tok_en-0123456789abcdef' ? { groupId: 'js-g1', groupName: 'Depa' } : null,
    ),
  },
}));
vi.mock('@/lib/data/adapter', () => ({ storageAdapter: hubAdapter, dataBackend: 'hub' }));
vi.mock('../client', () => ({
  requireSupabase: () => {
    throw new Error('the hub backend never reaches Supabase for group links');
  },
}));

import { createGroupLink, joinGroup, joinLink, listGroupLinks, preview } from './invites';

beforeEach(() => {
  $user.set({ uid: 'uid-ana' } as AuthUser);
  $profile.set({ id: 'uid-ana', name: 'Ana' } as never);
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-26T12:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  $user.set(null);
  $profile.set(null);
});

describe('group links on the hub', () => {
  it('makes a single-use hub invite and a #hub= link', async () => {
    const created = await createGroupLink('js-g1', {
      expiresInDays: 30,
      maxUses: 10,
      label: 'Familia',
    });
    expect(hubAdapter.createInvite).toHaveBeenCalledWith('js-g1', 30);
    expect(created.code).toBe(
      `hub:Tok_en-0123456789abcdef~${Date.parse('2026-12-31T00:00:00.000Z')}`,
    );
    expect(created.link).toMatch(/\/join\/#hub=Tok_en-0123456789abcdef~\d+$/);
    expect(created.invite).toMatchObject({
      maxUses: 1,
      uses: 0,
      groupId: 'js-g1',
      label: 'Familia',
      expiresAt: '2026-12-31T00:00:00.000Z',
    });
    expect(joinLink(created.code)).toBe(created.link);
  });

  it('previews from the link alone and joins under the profile name', async () => {
    const code = `hub:Tok_en-0123456789abcdef~${Date.parse('2026-12-31T00:00:00.000Z')}`;
    expect(await preview(code)).toMatchObject({
      status: 'ok',
      kind: 'group',
      expiresAt: '2026-12-31T00:00:00.000Z',
    });
    expect(await joinGroup(code)).toEqual({
      status: 'joined',
      groupId: 'js-g1',
      groupName: 'Depa',
    });
    expect(hubAdapter.joinWithToken).toHaveBeenLastCalledWith('Tok_en-0123456789abcdef', 'Ana');
    expect(await joinGroup('hub:Other_token-0123456789~1')).toEqual({ status: 'invalid' });
  });

  it('an expired link says so before anyone tries it', async () => {
    expect(
      await preview(`hub:Tok_en-0123456789abcdef~${Date.parse('2026-12-01T00:00:00.000Z')}`),
    ).toMatchObject({ status: 'expired' });
  });

  it('lists no links: a hub link is shown once, when it is made', async () => {
    expect(await listGroupLinks('js-g1')).toEqual([]);
  });
});
