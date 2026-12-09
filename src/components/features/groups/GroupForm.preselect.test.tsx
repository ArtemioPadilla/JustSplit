// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { AuthUser } from '@cyber-eco/types';
import { $authReady, $profile, $user } from '@/stores/session';

/**
 * F10b (spec F10 §3.4): the first-join card links to `/groups/new?with=<inviter id>`. The form
 * pre-selects that person, but only when they really are one of the caller's ACCEPTED friends (the
 * list the form already offers); anything else in the URL is ignored. The URL is a hint, never
 * authorization: the RLS insert check still decides who can be added.
 */
const { atom } = await import('nanostores');
const $preferredCurrency = atom('USD');
vi.mock('@/stores/preferences', () => ({ $preferredCurrency }));
vi.mock('@/stores/notifications', () => ({ notifySuccess: vi.fn(), notifyError: vi.fn() }));

const { useFriends, useProfiles, useCreateGroup } = vi.hoisted(() => ({
  useFriends: vi.fn(),
  useProfiles: vi.fn(),
  useCreateGroup: vi.fn(),
}));
vi.mock('@/lib/data/hooks/useFriends', () => ({ useFriends }));
vi.mock('@/lib/data/hooks/useProfiles', () => ({ useProfiles }));
vi.mock('@/lib/data/hooks/useCreateGroup', () => ({ useCreateGroup }));

const { GroupForm } = await import('./GroupForm');

const USER: AuthUser = {
  uid: 'u1',
  email: 'ana@example.com',
  displayName: 'Ana',
  photoURL: null,
  emailVerified: true,
};
const real = window.location;

function openWith(search: string) {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...real, search, assign: vi.fn() },
  });
}

beforeEach(() => {
  $user.set(USER);
  $profile.set({
    id: 'u1',
    name: 'Ana',
    apps: ['justsplit'],
    permissions: [],
    preferences: { preferredCurrency: 'USD' },
  });
  $authReady.set(true);
  useFriends.mockReturnValue({
    data: [
      { id: 'f1', users: ['u1', 'u2'], status: 'accepted', requestedBy: 'u2', createdAt: 'x' },
      { id: 'f2', users: ['u1', 'u3'], status: 'accepted', requestedBy: 'u1', createdAt: 'x' },
    ],
    isError: false,
    isRetrying: false,
    refetch: vi.fn(),
  });
  useProfiles.mockReturnValue({
    data: [
      { id: 'u2', name: 'Rosa', avatarUrl: null },
      { id: 'u3', name: 'Caro', avatarUrl: null },
    ],
    isError: false,
  });
  useCreateGroup.mockReturnValue({ mutateAsync: vi.fn(), isPending: false });
});
afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: real });
  $user.set(null);
});

describe('GroupForm ?with=', () => {
  it('pre-selects the named accepted friend', () => {
    openWith('?with=u2');
    render(<GroupForm />);
    expect(screen.getByRole('checkbox', { name: /rosa/i })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /caro/i })).not.toBeChecked();
  });

  it('ignores someone who is not an accepted friend', () => {
    openWith('?with=u9');
    render(<GroupForm />);
    for (const box of screen.getAllByRole('checkbox')) expect(box).not.toBeChecked();
  });

  it('selects nobody without the parameter', () => {
    openWith('');
    render(<GroupForm />);
    for (const box of screen.getAllByRole('checkbox')) expect(box).not.toBeChecked();
  });
});
