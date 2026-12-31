// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AuthUser } from '@cyber-eco/types';
import { $authReady, $user } from '@/stores/session';

const { preview, joinGroup, claimInviteOnce } = vi.hoisted(() => ({
  preview: vi.fn(),
  joinGroup: vi.fn(),
  claimInviteOnce: vi.fn(),
}));
vi.mock('@/lib/data/repos/invites', () => ({ preview, joinGroup }));
vi.mock('@/lib/invite-claim', () => ({ claimInviteOnce }));
// No Supabase env in unit tests: AuthIsland renders its children bare and the session atoms are ours.
vi.mock('@/lib/data/adapter', () => ({ authAdapter: null, profileStore: null }));

import JoinIsland from './JoinIsland';

/**
 * F2b (spec F2 §3.2, §5, §6, §12): `/join/` is where a group link lands, signed in or not.
 * Behavior contracts:
 *  - the code is taken from the fragment (stashed, URL stripped); without one the page says to open the
 *    link again; every state has exactly one h1;
 *  - signed out, a good group link shows the group and two equal ways forward that return here (`?next=/join/`);
 *  - signed in, it offers "Join <Group>" and "Not now"; success goes to the group and drops the stashed code;
 *  - every other outcome is one plain sentence in one polite status region, with a next step;
 *  - an app invitation is explained, not joined; offline the preview says so and writes are blocked.
 */
const CODE = 'K7QM-2XRA-9FJD-TW4P';
const USER = {
  uid: 'u-cami',
  email: 'cami@example.com',
  displayName: 'Cami',
} as unknown as AuthUser;
const okGroup = (over: Record<string, unknown> = {}) => ({
  status: 'ok' as const,
  inviterName: 'Ana',
  locked: false,
  maskedEmail: null,
  expiresAt: '2026-12-22T12:00:00+00:00',
  kind: 'group' as const,
  groupName: 'Lisbon trip',
  memberCount: 4,
  ...over,
});

function openAt(url: string) {
  window.history.replaceState({}, '', url);
}
const assign = vi.fn();
const realLocation = window.location;

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  $user.set(null);
  $authReady.set(true);
  preview.mockResolvedValue(okGroup());
  claimInviteOnce.mockResolvedValue(null);
  openAt(`/join/#invite=${CODE.toLowerCase()}`);
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      get hash() {
        return realLocation.hash;
      },
      get pathname() {
        return realLocation.pathname;
      },
      get search() {
        return realLocation.search;
      },
      assign,
    },
  });
});
afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
  Reflect.deleteProperty(navigator, 'onLine');
  $user.set(null);
  openAt('/');
});

function goOffline() {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
}

describe('the code', () => {
  it('previews the code from the fragment, stashes it and strips the address', async () => {
    render(<JoinIsland />);
    await screen.findByRole('heading', { level: 1, name: 'Ana invited you to join Lisbon trip' });
    expect(preview).toHaveBeenCalledWith(CODE);
    expect(sessionStorage.getItem('justsplit:invite-code')).toBe(CODE);
    expect(realLocation.hash).toBe('');
  });

  it('reads the stash after a reload', async () => {
    openAt('/join/');
    sessionStorage.setItem('justsplit:invite-code', CODE);
    render(<JoinIsland />);
    await screen.findByRole('heading', { level: 1, name: /Lisbon trip/ });
    expect(preview).toHaveBeenCalledWith(CODE);
  });

  it('without a code it says to open the link again and offers the dashboard', async () => {
    openAt('/join/');
    render(<JoinIsland />);
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Open your invite link again to join a group',
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /dashboard/i })).toHaveAttribute('href', '/');
    expect(preview).not.toHaveBeenCalled();
  });

  it('signed in with no code but a group joined at sign-up, it says so and opens the group', async () => {
    openAt('/join/');
    $user.set(USER);
    claimInviteOnce.mockResolvedValue({
      inviterId: 'u-ana',
      inviterName: 'Ana',
      groupId: 'g1',
      groupName: 'Lisbon trip',
    });
    render(<JoinIsland />);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'You joined Lisbon trip' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Lisbon trip' })).toHaveAttribute(
      'href',
      '/groups/g1',
    );
  });
});

describe('signed out', () => {
  it('shows the group and two equal ways to continue that return to /join/', async () => {
    render(<JoinIsland />);
    const card = await screen.findByRole('region', { name: 'Invitation' });
    expect(card).toHaveTextContent('4 members');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Create account to join' })).toHaveAttribute(
      'href',
      '/auth/signup/?next=/join/',
    );
    expect(screen.getByRole('link', { name: 'I have an account' })).toHaveAttribute(
      'href',
      '/auth/signin/?next=/join/',
    );
    expect(screen.queryByRole('button', { name: /^Join/ })).not.toBeInTheDocument();
  });

  it('an app invitation is explained and leads to sign-up (the code is already kept)', async () => {
    preview.mockResolvedValue(okGroup({ kind: 'app', groupName: null, memberCount: null }));
    render(<JoinIsland />);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'This is an invitation to JustSplit' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /create your account/i })).toHaveAttribute(
      'href',
      '/auth/signup/',
    );
  });
});

describe('signed in', () => {
  beforeEach(() => $user.set(USER));

  it('offers "Join <Group>" and an equally reachable "Not now"', async () => {
    render(<JoinIsland />);
    expect(await screen.findByRole('button', { name: 'Join Lisbon trip' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Not now' })).toHaveAttribute('href', '/');
    expect(screen.queryByRole('link', { name: 'Create account to join' })).not.toBeInTheDocument();
  });

  it('joining goes to the group and forgets the code', async () => {
    joinGroup.mockResolvedValue({ status: 'joined', groupId: 'g1', groupName: 'Lisbon trip' });
    render(<JoinIsland />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Join Lisbon trip' }));
    expect(joinGroup).toHaveBeenCalledWith(CODE);
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/groups/g1'));
    expect(sessionStorage.getItem('justsplit:invite-code')).toBeNull();
  });

  it('already a member goes to the group too', async () => {
    joinGroup.mockResolvedValue({
      status: 'already_member',
      groupId: 'g1',
      groupName: 'Lisbon trip',
    });
    render(<JoinIsland />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Join Lisbon trip' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/groups/g1'));
  });

  it('a full group is one sentence in the one status region, with a way out', async () => {
    joinGroup.mockResolvedValue({ status: 'group_full' });
    render(<JoinIsland />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Join Lisbon trip' }));
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('This group is full (50 members). Ask Ana to make room.');
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(assign).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Not now' })).toBeInTheDocument();
  });

  it.each([
    ['expired', 'This link has expired. Ask Ana for a new one.'],
    ['revoked', 'Ana turned this link off. Ask them for a new one.'],
    ['used_up', 'This link has been used too many times. Ask Ana for a new one.'],
    ['invalid', "This invitation isn't valid. Check the link, or ask Ana for a new one."],
    ['rate_limited', 'Too many attempts. Try again in an hour.'],
  ])('%s is one plain sentence', async (status, sentence) => {
    joinGroup.mockResolvedValue({ status });
    render(<JoinIsland />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Join Lisbon trip' }));
    expect(await screen.findByRole('status')).toHaveTextContent(sentence);
  });

  it('a network error says it could not join and lets the person try again', async () => {
    joinGroup.mockRejectedValueOnce(new Error('Failed to fetch'));
    joinGroup.mockResolvedValue({ status: 'joined', groupId: 'g1', groupName: 'Lisbon trip' });
    const user = userEvent.setup();
    render(<JoinIsland />);
    await user.click(await screen.findByRole('button', { name: 'Join Lisbon trip' }));
    expect(await screen.findByRole('status')).toHaveTextContent(/couldn't join/i);
    await user.click(screen.getByRole('button', { name: 'Join Lisbon trip' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/groups/g1'));
  });

  it('an app invitation says the account already exists', async () => {
    preview.mockResolvedValue(okGroup({ kind: 'app', groupName: null, memberCount: null }));
    render(<JoinIsland />);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'This is an invitation to JustSplit' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/you already have a JustSplit account/i)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /create your account/i })).not.toBeInTheDocument();
  });
});

describe('an invitation that cannot be used', () => {
  it.each([
    ['expired', 'This invitation has expired. Ask Ana for a new one.'],
    ['revoked', 'Ana turned this invitation off. Ask them for a new one.'],
    ['used_up', 'This invitation has already been used. Ask Ana for a new one.'],
  ])('%s shows the card sentence under one h1, and a way forward', async (status, sentence) => {
    preview.mockResolvedValue(okGroup({ status }));
    render(<JoinIsland />);
    const card = await screen.findByRole('region', { name: 'Invitation' });
    expect(card).toHaveTextContent(sentence);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Create account to join' })).not.toBeInTheDocument();
  });

  it('an invalid code reads the same, signed in it leads to the dashboard', async () => {
    $user.set(USER);
    preview.mockResolvedValue({ status: 'invalid' });
    render(<JoinIsland />);
    const card = await screen.findByRole('region', { name: 'Invitation' });
    expect(card).toHaveTextContent("This invitation isn't valid.");
    expect(screen.getByRole('link', { name: /dashboard/i })).toHaveAttribute('href', '/');
    expect(screen.queryByRole('button', { name: /^Join/ })).not.toBeInTheDocument();
  });
});

describe('connection', () => {
  it('offline the preview says so, under one h1', async () => {
    goOffline();
    render(<JoinIsland />);
    expect(
      await screen.findByText("You're offline. Connect to see this invitation."),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(preview).not.toHaveBeenCalled();
  });

  it('a failed check that is not about the connection says it could not check, and retries', async () => {
    preview.mockRejectedValueOnce(new Error('boom'));
    render(<JoinIsland />);
    expect(
      await screen.findByRole('heading', { level: 1, name: "We couldn't check this invitation" }),
    ).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('heading', { level: 1, name: /Lisbon trip/ });
  });

  it('losing the connection after the preview blocks Join with the shared sentence', async () => {
    $user.set(USER);
    render(<JoinIsland />);
    const join = await screen.findByRole('button', { name: 'Join Lisbon trip' });
    expect(join).not.toHaveAttribute('aria-disabled');
    act(() => {
      goOffline();
      window.dispatchEvent(new Event('offline'));
    });
    await waitFor(() => expect(join).toHaveAttribute('aria-disabled', 'true'));
    const described = join.getAttribute('aria-describedby');
    expect(described && document.getElementById(described)).toHaveTextContent(
      /offline|connection/i,
    );
    await userEvent.setup().click(join);
    expect(joinGroup).not.toHaveBeenCalled();
    expect(within(document.body).queryByRole('alert')).not.toBeInTheDocument();
  });
});
