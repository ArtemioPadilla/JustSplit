// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AuthUser } from '@cyber-eco/types';
import type { AppInvite } from '@/schemas/invite';
import { OfflineWriteError } from '@/lib/offline-write';
import { $user } from '@/stores/session';
import {
  OFFLINE_SENTENCE,
  expectBlocked,
  expectWritable,
  restoreOnLine,
  setOnLine,
} from '@/tests/offline-helpers';

/**
 * F10b (spec F10 §3.3, §3.5, §5; ADR 0015). Behavior contracts:
 *  - the page says "N of 5 invitations left" from the caller's own rows;
 *  - creating an invitation shows the link ONCE in a labelled region with Share / Copy link /
 *    Copy code and the sentence "Anyone with this link can join until <date>. It works once.";
 *    after it is closed, or on the next visit, the link is gone for good;
 *  - the quota error is a plain sentence, not a database message;
 *  - Turn off revokes that one invitation;
 *  - offline, every write control is blocked and explained, the list still renders from the cache,
 *    and what was typed stays;
 *  - every action is announced once, through the shared toast region.
 */
const { useInvites, useInviteQuota, useCreateInvite, useRevokeInvite } = vi.hoisted(() => ({
  useInvites: vi.fn(),
  useInviteQuota: vi.fn(),
  useCreateInvite: vi.fn(),
  useRevokeInvite: vi.fn(),
}));
vi.mock('@/lib/data/hooks/useInvites', () => ({ useInvites, useInviteQuota }));
vi.mock('@/lib/data/hooks/useCreateInvite', () => ({ useCreateInvite }));
vi.mock('@/lib/data/hooks/useRevokeInvite', () => ({ useRevokeInvite }));

const { notifySuccess, notifyError } = vi.hoisted(() => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
}));
vi.mock('@/stores/notifications', () => ({ notifySuccess, notifyError }));

// The quota error class lives in the repo; the panel only needs its identity.
const { InviteQuotaError } = vi.hoisted(() => ({
  InviteQuotaError: class InviteQuotaError extends Error {
    constructor() {
      super('invite_quota_exceeded');
      this.name = 'InviteQuotaError';
    }
  },
}));
vi.mock('@/lib/data/repos/invites', () => ({ InviteQuotaError }));

import { InvitesPanel } from './InvitesPanel';

const USER = { uid: 'u1', email: 'ana@example.com', displayName: 'Ana' } as unknown as AuthUser;
const FUTURE = new Date(Date.now() + 12 * 86_400_000).toISOString();
const PAST = new Date(Date.now() - 3 * 86_400_000).toISOString();
const invite = (over: Partial<AppInvite> = {}): AppInvite => ({
  id: 'inv-1',
  label: 'Mamá',
  lockedEmail: null,
  expiresAt: FUTURE,
  maxUses: 1,
  uses: 0,
  revokedAt: null,
  groupId: null,
  groupName: null,
  createdBy: null,
  joined: [],
  createdAt: new Date().toISOString(),
  ...over,
});
const LINK = 'https://split.cybere.co/auth/signup/#invite=K7QM-2XRA-9FJD-TW4P';
const CODE = 'K7QM-2XRA-9FJD-TW4P';

let createMutate: ReturnType<typeof vi.fn>;
let revokeMutate: ReturnType<typeof vi.fn>;
let writeText: ReturnType<typeof vi.fn>;

/** `userEvent.setup()` installs its own clipboard stub, so ours goes in AFTER it (same as AddFriendForm.test). */
function installClipboard() {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
}

function setQuota(data: { quota: number; live: number; left: number } | undefined) {
  useInviteQuota.mockReturnValue({ data });
}

function setList(rows: AppInvite[] | undefined, extra: Record<string, unknown> = {}) {
  useInvites.mockReturnValue({
    data: rows,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
    ...extra,
  });
}

beforeEach(() => {
  $user.set(USER);
  vi.clearAllMocks();
  createMutate = vi.fn().mockResolvedValue({
    invite: invite({ id: 'inv-new', label: 'Mamá' }),
    code: CODE,
    link: LINK,
  });
  revokeMutate = vi.fn().mockResolvedValue(undefined);
  useCreateInvite.mockReturnValue({ mutateAsync: createMutate, isPending: false });
  useRevokeInvite.mockReturnValue({ mutateAsync: revokeMutate, isPending: false });
  setList([]);
  setQuota({ quota: 5, live: 0, left: 5 });
  writeText = vi.fn().mockResolvedValue(undefined);
});
afterEach(() => {
  $user.set(null);
  restoreOnLine();
  Reflect.deleteProperty(navigator, 'share');
});

describe('InvitesPanel: header and list', () => {
  it('says how many invitations are left, from the server (not a client count)', () => {
    setList([invite({ id: 'a', uses: 1 })]);
    setQuota({ quota: 8, live: 3, left: 5 });
    render(<InvitesPanel />);
    expect(screen.getByText('5 of 8 invitations left')).toBeInTheDocument();
  });

  it('shows no count until the server has answered, and never invents one', () => {
    setQuota(undefined);
    render(<InvitesPanel />);
    expect(screen.queryByText(/invitations left/)).not.toBeInTheDocument();
  });

  it('names the friend on a joined row', () => {
    setList([
      invite({ id: 'j', label: 'Mamá', uses: 1, joined: [{ userId: 'u9', name: 'Rosa Padilla' }] }),
    ]);
    render(<InvitesPanel />);
    expect(screen.getByRole('listitem')).toHaveTextContent(
      "Joined · you're now friends with Rosa Padilla",
    );
  });

  it('shows one status sentence per invitation', () => {
    setList([
      invite({ id: 'a', label: 'Mamá' }),
      invite({ id: 'b', label: 'Carlos', uses: 1 }),
      invite({ id: 'c', label: 'Tía', expiresAt: PAST }),
      invite({ id: 'd', label: 'Beto', revokedAt: PAST }),
    ]);
    render(<InvitesPanel />);
    const list = screen.getByRole('list', { name: 'Your invitations' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(4);
    expect(items[0]).toHaveTextContent(/Waiting · expires/);
    expect(items[1]).toHaveTextContent(/Used · waiting for them to confirm/);
    expect(items[2]).toHaveTextContent(/Expired/);
    expect(items[3]).toHaveTextContent(/Turned off/);
  });

  it('with none yet, explains what an invitation does', () => {
    render(<InvitesPanel />);
    expect(screen.getByText(/you haven't invited anyone yet/i)).toBeInTheDocument();
    expect(screen.getByText(/connected as friends/i)).toBeInTheDocument();
  });

  it('shows a skeleton while loading and a retry on error', async () => {
    setList(undefined);
    const { rerender, container } = render(<InvitesPanel />);
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    const refetch = vi.fn();
    setList(undefined, { isError: true, refetch });
    rerender(<InvitesPanel />);
    await userEvent.setup().click(screen.getByRole('button', { name: /retry/i }));
    expect(refetch).toHaveBeenCalled();
  });
});

describe('InvitesPanel: create and show once', () => {
  async function createOne(label = 'Mamá', email = '') {
    const user = userEvent.setup();
    installClipboard();
    await user.type(screen.getByLabelText(/who is it for/i), label);
    if (email) await user.type(screen.getByLabelText(/only for this email/i), email);
    await user.click(screen.getByRole('button', { name: 'Create invitation' }));
    return user;
  }

  it('creates with the optional label and e-mail, then shows the link once, in a labelled region', async () => {
    render(<InvitesPanel />);
    await createOne('Mamá', 'Rosa@Gmail.com');
    expect(createMutate).toHaveBeenCalledWith({ label: 'Mamá', lockedEmail: 'Rosa@Gmail.com' });

    const region = await screen.findByRole('region', { name: 'Your invitation link' });
    expect(region).toHaveTextContent(LINK);
    expect(region).toHaveTextContent(/anyone with this link can join until .*\. it works once\./i);
    expect(within(region).getByRole('button', { name: 'Copy link' })).toBeInTheDocument();
    expect(within(region).getByRole('button', { name: 'Copy code' })).toBeInTheDocument();
    expect(region).toHaveTextContent(/won't be shown again/i);
  });

  it('moves focus to the new region and announces the creation exactly once', async () => {
    render(<InvitesPanel />);
    await createOne();
    const region = await screen.findByRole('region', { name: 'Your invitation link' });
    await waitFor(() => expect(region.contains(document.activeElement)).toBe(true));
    expect(notifySuccess).toHaveBeenCalledTimes(1);
    expect(notifySuccess).toHaveBeenCalledWith('Invitation created');
  });

  it('Copy link and Copy code each copy the right text and announce once', async () => {
    render(<InvitesPanel />);
    const user = await createOne();
    await user.click(await screen.findByRole('button', { name: 'Copy link' }));
    expect(writeText).toHaveBeenLastCalledWith(LINK);
    await user.click(screen.getByRole('button', { name: 'Copy code' }));
    expect(writeText).toHaveBeenLastCalledWith(CODE);
    expect(notifySuccess).toHaveBeenCalledWith('Link copied');
    expect(notifySuccess).toHaveBeenCalledWith('Code copied');
    expect(notifySuccess).toHaveBeenCalledTimes(3); // created, link, code: one each
  });

  it('a failed copy says so once and shows the text to copy by hand', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    render(<InvitesPanel />);
    const user = await createOne();
    await user.click(await screen.findByRole('button', { name: 'Copy link' }));
    expect(notifyError).toHaveBeenCalledTimes(1);
    expect(notifyError.mock.calls[0]?.[0]).toMatch(/couldn't copy/i);
  });

  it('Share… opens the OS share sheet with the spec message, when the device has one', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { configurable: true, value: share });
    render(<InvitesPanel />);
    const user = await createOne();
    await user.click(await screen.findByRole('button', { name: 'Share…' }));
    expect(share).toHaveBeenCalledWith({
      title: 'JustSplit invitation',
      text: `I'm using JustSplit to split costs. Here's an invitation: ${LINK}`,
    });
  });

  it('dismissing the sheet is not an error; no Share… without the API', async () => {
    const abort = Object.assign(new DOMException('x', 'AbortError'));
    const share = vi.fn().mockRejectedValue(abort);
    Object.defineProperty(navigator, 'share', { configurable: true, value: share });
    const { unmount } = render(<InvitesPanel />);
    const user = await createOne();
    await user.click(await screen.findByRole('button', { name: 'Share…' }));
    expect(notifyError).not.toHaveBeenCalled();
    unmount();

    Reflect.deleteProperty(navigator, 'share');
    render(<InvitesPanel />);
    await createOne();
    await screen.findByRole('region', { name: 'Your invitation link' });
    expect(screen.queryByRole('button', { name: 'Share…' })).not.toBeInTheDocument();
  });

  it('"Done" removes the link for good and returns to the form', async () => {
    render(<InvitesPanel />);
    const user = await createOne();
    await user.click(await screen.findByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('region', { name: 'Your invitation link' })).not.toBeInTheDocument();
    expect(screen.queryByText(LINK)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/who is it for/i)).toHaveValue('');
  });

  it('the link never comes back on a later visit (it is only in this page state)', async () => {
    const { unmount } = render(<InvitesPanel />);
    await createOne();
    await screen.findByRole('region', { name: 'Your invitation link' });
    unmount();
    render(<InvitesPanel />);
    expect(screen.queryByRole('region', { name: 'Your invitation link' })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('K7QM');
  });

  it('blank optional fields send nothing', async () => {
    render(<InvitesPanel />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Create invitation' }));
    expect(createMutate).toHaveBeenCalledWith({ label: undefined, lockedEmail: undefined });
  });

  it('rejects a malformed locked e-mail before asking the server', async () => {
    render(<InvitesPanel />);
    await createOne('Mamá', 'not-an-email');
    expect(createMutate).not.toHaveBeenCalled();
    expect(await screen.findByText(/enter a full email address/i)).toBeInTheDocument();
  });

  it('the quota error is one plain sentence, announced once', async () => {
    createMutate.mockRejectedValue(new InviteQuotaError());
    render(<InvitesPanel />);
    await createOne();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/used all your invitations/i);
    expect(alert).toHaveTextContent(/turn off one/i);
    expect(alert.textContent).not.toMatch(/invite_quota_exceeded|P0403/);
    expect(notifyError).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: 'Your invitation link' })).not.toBeInTheDocument();
  });

  it('any other failure is a generic sentence and keeps what was typed', async () => {
    createMutate.mockRejectedValue(new Error('boom: sql detail'));
    render(<InvitesPanel />);
    await createOne('Mamá');
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn't create the invitation/i);
    expect(document.body).not.toHaveTextContent('sql detail');
    expect(screen.getByLabelText(/who is it for/i)).toHaveValue('Mamá');
  });

  it('"Create a new one" on an expired row starts the form from that label', async () => {
    setList([invite({ id: 'x', label: 'Tía', expiresAt: PAST })]);
    render(<InvitesPanel />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Create a new one for Tía' }));
    expect(screen.getByLabelText(/who is it for/i)).toHaveValue('Tía');
    expect(screen.getByLabelText(/who is it for/i)).toHaveFocus();
  });
});

describe('InvitesPanel: Turn off', () => {
  it('revokes that invitation after one confirmation and announces once', async () => {
    setList([invite({ id: 'inv-1', label: 'Mamá' }), invite({ id: 'inv-2', label: 'Carlos' })]);
    render(<InvitesPanel />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Turn off the invitation for Carlos' }));
    await user.click(
      screen.getByRole('button', { name: 'Yes, turn off the invitation for Carlos' }),
    );
    expect(revokeMutate).toHaveBeenCalledWith('inv-2');
    expect(revokeMutate).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(notifySuccess).toHaveBeenCalledWith('Invitation turned off'));
    expect(notifySuccess).toHaveBeenCalledTimes(1);
  });

  it('a failed revoke says so and does not claim success', async () => {
    revokeMutate.mockRejectedValue(new Error('rls'));
    setList([invite({ id: 'inv-1' })]);
    render(<InvitesPanel />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Turn off the invitation for Mamá' }));
    await user.click(screen.getByRole('button', { name: 'Yes, turn off the invitation for Mamá' }));
    await waitFor(() => expect(notifyError).toHaveBeenCalledTimes(1));
    expect(notifySuccess).not.toHaveBeenCalled();
  });
});

describe('InvitesPanel: offline (ADR 0015)', () => {
  it('blocks every write control with the one shared sentence; the list still renders', async () => {
    setList([invite({ id: 'inv-1', label: 'Mamá' })]);
    render(<InvitesPanel />);
    const create = screen.getByRole('button', { name: 'Create invitation' });
    const turnOff = screen.getByRole('button', { name: 'Turn off the invitation for Mamá' });
    expectWritable(create);
    expectWritable(turnOff);

    setOnLine(false);
    expectBlocked(screen.getByRole('button', { name: 'Create invitation' }));
    expectBlocked(screen.getByRole('button', { name: 'Turn off the invitation for Mamá' }));
    expect(screen.getAllByText(OFFLINE_SENTENCE)).toHaveLength(1);
    expect(screen.getByText('5 of 5 invitations left')).toBeInTheDocument();
    expect(screen.getByRole('listitem')).toHaveTextContent('Mamá');

    setOnLine(true);
    expectWritable(screen.getByRole('button', { name: 'Create invitation' }));
    expect(screen.queryByText(OFFLINE_SENTENCE)).not.toBeInTheDocument();
  });

  it('submitting offline does nothing, and what was typed stays', async () => {
    render(<InvitesPanel />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/who is it for/i), 'Mamá');
    setOnLine(false);
    await user.click(screen.getByRole('button', { name: 'Create invitation' }));
    expect(createMutate).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/who is it for/i)).toHaveValue('Mamá');
  });

  it('an OfflineWriteError from the data layer shows the shared sentence', async () => {
    createMutate.mockRejectedValue(new OfflineWriteError());
    render(<InvitesPanel />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Create invitation' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(OFFLINE_SENTENCE);
  });

  it('copying an already shown link still works offline (it is not a write)', async () => {
    render(<InvitesPanel />);
    const user = userEvent.setup();
    installClipboard();
    await user.click(screen.getByRole('button', { name: 'Create invitation' }));
    await screen.findByRole('region', { name: 'Your invitation link' });
    setOnLine(false);
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(writeText).toHaveBeenCalledWith(LINK);
  });
});
