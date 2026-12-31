// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { claim } = vi.hoisted(() => ({ claim: vi.fn() }));
vi.mock('@/lib/data/repos/invites', () => ({ claim }));

import { useFirstJoin } from '@/lib/use-first-join';
import { FirstJoinCard } from './FirstJoinCard';

/**
 * F10b (spec F10 §3.4). Behavior contracts:
 *  - after joining through an invitation, the dashboard shows ONE dismissible card:
 *    "You're connected with Ana. Create a group to start splitting." with two real links;
 *  - "Create a group with Ana" opens the group form with Ana pre-selected (`?with=<id>`);
 *  - dismissing hides it for good; users who joined without an inviter never see it;
 *  - the claim runs once per user per device (idempotent on the server, guarded locally).
 */
beforeEach(() => {
  localStorage.clear();
  claim.mockReset();
});

describe('FirstJoinCard', () => {
  it('names the inviter, says what to do next and offers both actions', () => {
    render(<FirstJoinCard inviterId="u-ana" inviterName="Ana" onDismiss={() => {}} />);
    const card = screen.getByRole('region', { name: "You're connected with Ana" });
    expect(card).toHaveTextContent('Create a group to start splitting.');
    expect(screen.getByRole('link', { name: 'Create a group with Ana' })).toHaveAttribute(
      'href',
      '/groups/new?with=u-ana',
    );
    expect(screen.getByRole('link', { name: 'Add an expense' })).toHaveAttribute(
      'href',
      '/expenses/new',
    );
  });

  it('dismiss calls back and names what it dismisses', async () => {
    const onDismiss = vi.fn();
    render(<FirstJoinCard inviterId="u-ana" inviterName="Ana" onDismiss={onDismiss} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Dismiss this message' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('is not a live region (it is on the page when the dashboard loads, not an event)', () => {
    render(<FirstJoinCard inviterId="u-ana" inviterName="Ana" onDismiss={() => {}} />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

/**
 * F2b (spec F2 §3.3): when the invitation was a group link the claim joined a group and made no
 * friendship, so the card says which group, offers to open it, and never claims a connection.
 */
describe('FirstJoinCard: a group join', () => {
  it('names the group and opens it', () => {
    render(
      <FirstJoinCard
        inviterId="u-ana"
        inviterName="Ana"
        groupId="g1"
        groupName="Lisbon trip"
        onDismiss={() => {}}
      />,
    );
    const card = screen.getByRole('region', { name: 'You joined Lisbon trip' });
    expect(card.textContent).not.toMatch(/connected with/i);
    expect(screen.getByRole('link', { name: 'Open Lisbon trip' })).toHaveAttribute(
      'href',
      '/groups/g1',
    );
    expect(screen.queryByRole('link', { name: /Create a group with/ })).not.toBeInTheDocument();
  });

  it('can still be dismissed', async () => {
    const onDismiss = vi.fn();
    render(
      <FirstJoinCard
        inviterId="u-ana"
        inviterName="Ana"
        groupId="g1"
        groupName="Lisbon trip"
        onDismiss={onDismiss}
      />,
    );
    await userEvent.setup().click(screen.getByRole('button', { name: 'Dismiss this message' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

describe('useFirstJoin: a group join', () => {
  it('keeps the group of the claim for the card', async () => {
    claim.mockResolvedValue({
      inviterId: 'u-ana',
      inviterName: 'Ana',
      friended: false,
      groupId: 'g1',
      groupName: 'Lisbon trip',
    });
    const { result } = renderHook(() => useFirstJoin('u1'));
    await waitFor(() =>
      expect(result.current.firstJoin).toEqual({
        inviterId: 'u-ana',
        inviterName: 'Ana',
        groupId: 'g1',
        groupName: 'Lisbon trip',
      }),
    );
  });
});

describe('useFirstJoin', () => {
  it('claims once and returns the inviter, then dismiss clears it', async () => {
    claim.mockResolvedValue({ inviterId: 'u-ana', inviterName: 'Ana', friended: true });
    const { result } = renderHook(() => useFirstJoin('u1'));
    expect(result.current.firstJoin).toBeNull();
    await waitFor(() =>
      expect(result.current.firstJoin).toEqual({ inviterId: 'u-ana', inviterName: 'Ana' }),
    );
    act(() => result.current.dismiss());
    expect(result.current.firstJoin).toBeNull();
    expect(claim).toHaveBeenCalledTimes(1);
  });

  it('survives a remount without calling the server again (the flag is per user)', async () => {
    claim.mockResolvedValue({ inviterId: 'u-ana', inviterName: 'Ana', friended: true });
    const first = renderHook(() => useFirstJoin('u1'));
    await waitFor(() => expect(first.result.current.firstJoin).not.toBeNull());
    first.unmount();
    const second = renderHook(() => useFirstJoin('u1'));
    await waitFor(() => expect(second.result.current.firstJoin).not.toBeNull());
    expect(claim).toHaveBeenCalledTimes(1);
  });

  it('nothing to claim: no card', async () => {
    claim.mockResolvedValue(null);
    const { result } = renderHook(() => useFirstJoin('u1'));
    await waitFor(() => expect(claim).toHaveBeenCalled());
    expect(result.current.firstJoin).toBeNull();
  });

  it('does nothing without a user', () => {
    renderHook(() => useFirstJoin(undefined));
    expect(claim).not.toHaveBeenCalled();
  });

  it('a failing claim never breaks the dashboard', async () => {
    claim.mockRejectedValue(new Error('network'));
    const { result } = renderHook(() => useFirstJoin('u1'));
    await waitFor(() => expect(claim).toHaveBeenCalled());
    expect(result.current.firstJoin).toBeNull();
  });
});
