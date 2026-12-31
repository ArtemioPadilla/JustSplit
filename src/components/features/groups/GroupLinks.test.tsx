// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AppInvite } from '@/schemas/invite';
import { OfflineWriteError } from '@/lib/offline-write';
import { OFFLINE_SENTENCE, expectBlocked, restoreOnLine, setOnLine } from '@/tests/offline-helpers';

/**
 * F2c (spec F2 §3.1, §6). Behavior contracts for the group page's "Invite links" list (admins only; the
 * parent decides who):
 *  - it lists the links that still work, each saying who made it, "3 of 10 used" as text and when it ends;
 *  - "Turn off" names its link, asks once, revokes by id and is announced once;
 *  - loading, empty and error each say one plain thing;
 *  - offline, Turn off is blocked and explained.
 */
const { useGroupLinks, useRevokeInvite } = vi.hoisted(() => ({
  useGroupLinks: vi.fn(),
  useRevokeInvite: vi.fn(),
}));
vi.mock('@/lib/data/hooks/useGroupLinks', () => ({ useGroupLinks }));
vi.mock('@/lib/data/hooks/useRevokeInvite', () => ({ useRevokeInvite }));

const { notifySuccess, notifyError } = vi.hoisted(() => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
}));
vi.mock('@/stores/notifications', () => ({ notifySuccess, notifyError }));

import { GroupLinks } from './GroupLinks';

// Only the clock is faked (timers stay real for userEvent), so "now" and "16 Dec" are the same year.
const PAST = '2026-12-07T12:00:00Z';
const link = (over: Partial<AppInvite> = {}): AppInvite => ({
  id: 'l1',
  label: null,
  lockedEmail: null,
  expiresAt: '2026-12-16T12:00:00Z',
  maxUses: 10,
  uses: 3,
  revokedAt: null,
  groupId: 'g1',
  groupName: null,
  createdBy: 'u1',
  joined: [],
  createdAt: '2026-12-09T12:00:00Z',
  ...over,
});
const NAMES = { u1: 'Ana', u2: 'Beto' };

let revokeMutate: ReturnType<typeof vi.fn>;

function setList(data: AppInvite[] | undefined, extra: Record<string, unknown> = {}) {
  useGroupLinks.mockReturnValue({ data, isError: false, ...extra });
}
const renderList = () => render(<GroupLinks groupId="g1" uid="u1" names={NAMES} />);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-10T12:00:00Z') });
  revokeMutate = vi.fn().mockResolvedValue(undefined);
  useRevokeInvite.mockReturnValue({ mutateAsync: revokeMutate, isPending: false });
  setList([]);
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  restoreOnLine();
});

describe('GroupLinks: the list', () => {
  it('has a heading and lists a link with who made it, how many used it and when it ends', () => {
    setList([link()]);
    renderList();
    expect(screen.getByRole('heading', { name: 'Invite links' })).toBeInTheDocument();
    const item = screen.getByRole('listitem');
    expect(item).toHaveTextContent('Created by you');
    expect(item).toHaveTextContent('3 of 10 used');
    expect(item).toHaveTextContent('until 16 Dec');
  });

  it("names another admin from the page's names, and says so when it cannot", () => {
    setList([
      link({ id: 'a', createdBy: 'u2' }),
      link({ id: 'b', createdBy: 'u-gone' }),
      link({ id: 'c', createdBy: null }),
    ]);
    renderList();
    const items = screen.getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Created by Beto');
    expect(items[1]).toHaveTextContent('Created by someone who is no longer an admin');
    expect(items[2]).toHaveTextContent('Created by someone who is no longer an admin');
  });

  // A choice: only links that still work are listed. A link that is turned off, expired or used up
  // cannot be used and needs nothing from an admin, so it would only be noise on a page about members.
  it('lists only the links that still work', () => {
    setList([
      link({ id: 'ok' }),
      link({ id: 'off', revokedAt: PAST }),
      link({ id: 'old', expiresAt: PAST }),
      link({ id: 'full', uses: 10 }),
    ]);
    renderList();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('with none, says so and what a link is for', () => {
    renderList();
    expect(screen.getByText('No active links.')).toBeInTheDocument();
    expect(screen.getByText(/create one to invite people to this group/i)).toBeInTheDocument();
  });

  it('shows a skeleton while loading, and one sentence on error', () => {
    setList(undefined);
    const { container, rerender } = renderList();
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    setList(undefined, { isError: true });
    rerender(<GroupLinks groupId="g1" uid="u1" names={NAMES} />);
    expect(screen.getByText(/couldn't load the invite links/i)).toBeInTheDocument();
  });

  it('keeps showing cached links when a refetch fails', () => {
    setList([link()], { isError: true });
    renderList();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });
});

describe('GroupLinks: Turn off', () => {
  const OFF = 'Turn off link created 9 Dec by you';

  it('names its link, asks once, revokes by id and announces once', async () => {
    setList([link({ id: 'l7' })]);
    const user = userEvent.setup();
    renderList();
    await user.click(screen.getByRole('button', { name: OFF }));
    expect(revokeMutate).not.toHaveBeenCalled();
    expect(screen.getByText(/stops working right away/i)).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'Yes, turn off link created 9 Dec by you' }),
    );
    expect(revokeMutate).toHaveBeenCalledWith('l7');
    expect(notifySuccess).toHaveBeenCalledTimes(1);
    expect(notifySuccess).toHaveBeenCalledWith('Link turned off');
  });

  it('"Keep it" backs out and returns focus to Turn off', async () => {
    setList([link()]);
    const user = userEvent.setup();
    renderList();
    await user.click(screen.getByRole('button', { name: OFF }));
    await user.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(revokeMutate).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: OFF })).toHaveFocus();
  });

  it('gives each row a name of its own', () => {
    setList([
      link({ id: 'a' }),
      link({ id: 'b', createdBy: 'u2', createdAt: '2026-12-10T12:00:00Z' }),
    ]);
    renderList();
    const names = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual([OFF, 'Turn off link created 10 Dec by Beto']);
  });

  it('a failure is one plain sentence, not the database message', async () => {
    revokeMutate.mockRejectedValue(new Error('boom: sql detail'));
    setList([link()]);
    const user = userEvent.setup();
    renderList();
    await user.click(screen.getByRole('button', { name: OFF }));
    await user.click(
      screen.getByRole('button', { name: 'Yes, turn off link created 9 Dec by you' }),
    );
    expect(notifyError).toHaveBeenCalledTimes(1);
    expect(notifyError.mock.calls[0]?.[0]).toMatch(/couldn't turn this link off/i);
    expect(notifySuccess).not.toHaveBeenCalled();
  });

  it('offline: blocked, explained, and does nothing', async () => {
    setOnLine(false);
    setList([link()]);
    const user = userEvent.setup();
    renderList();
    const button = screen.getByRole('button', { name: OFF });
    expectBlocked(button);
    expect(screen.getByText(OFFLINE_SENTENCE)).toBeInTheDocument();
    await user.click(button);
    expect(screen.queryByText(/stops working right away/i)).not.toBeInTheDocument();
    expect(revokeMutate).not.toHaveBeenCalled();
  });

  it('a refused write (went offline mid-way) is explained, not generic', async () => {
    revokeMutate.mockRejectedValue(new OfflineWriteError());
    setList([link()]);
    const user = userEvent.setup();
    renderList();
    await user.click(screen.getByRole('button', { name: OFF }));
    await user.click(
      screen.getByRole('button', { name: 'Yes, turn off link created 9 Dec by you' }),
    );
    expect(notifyError).toHaveBeenCalledWith(OFFLINE_SENTENCE);
  });
});

describe('GroupLinks: shared page state', () => {
  it('uses the page connection state when one is passed and renders no notice of its own', () => {
    setList([link()]);
    const write = {
      canWrite: false,
      noticeId: 'page-n',
      blocked: { 'aria-disabled': true as const, 'aria-describedby': 'page-n' },
    };
    render(<GroupLinks groupId="g1" uid="u1" names={NAMES} write={write} />);
    expect(screen.getByRole('button', { name: /turn off link/i })).toHaveAttribute(
      'aria-describedby',
      'page-n',
    );
    expect(within(document.body).queryByText(OFFLINE_SENTENCE)).not.toBeInTheDocument();
  });
});
