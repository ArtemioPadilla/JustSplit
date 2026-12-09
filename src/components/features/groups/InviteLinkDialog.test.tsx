// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AppInvite } from '@/schemas/invite';
import { OfflineWriteError } from '@/lib/offline-write';
import { OFFLINE_SENTENCE, expectBlocked, restoreOnLine, setOnLine } from '@/tests/offline-helpers';

/**
 * F2c (spec F2 §3.1, §6). Behavior contracts for "Invite with a link" (group admins; the parent decides):
 *  - a plain button opens a dialog with two labelled radio groups, "Expires in" (7 days by default) and
 *    "Can be used" (10 times by default);
 *  - "Create link" makes the link and shows it ONCE, in a read-only field with an accessible name, with
 *    Copy, Share where the device has it, and the plain sentence about who can join until when;
 *  - the quota error is one plain sentence in the dialog; any other failure is generic and keeps the choices;
 *  - creating is announced once, through the shared toast region, and focus moves to the link;
 *  - offline, the button and "Create link" are blocked and explained.
 */
const { useCreateGroupLink } = vi.hoisted(() => ({ useCreateGroupLink: vi.fn() }));
vi.mock('@/lib/data/hooks/useCreateGroupLink', () => ({ useCreateGroupLink }));

const { notifySuccess, notifyError } = vi.hoisted(() => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
}));
vi.mock('@/stores/notifications', () => ({ notifySuccess, notifyError }));

const { InviteQuotaError } = vi.hoisted(() => ({
  InviteQuotaError: class InviteQuotaError extends Error {
    constructor() {
      super('invite_quota_exceeded');
      this.name = 'InviteQuotaError';
    }
  },
}));
vi.mock('@/lib/data/repos/invites', () => ({ InviteQuotaError }));

import { InviteLinkDialog } from './InviteLinkDialog';

const CODE = 'K7QM-2XRA-9FJD-TW4P';
const LINK = `https://split.cybere.co/join/#invite=${CODE}`;
const invite = (over: Partial<AppInvite> = {}): AppInvite => ({
  id: 'inv-new',
  label: null,
  lockedEmail: null,
  expiresAt: '2026-12-16T12:00:00Z',
  maxUses: 10,
  uses: 0,
  revokedAt: null,
  groupId: 'g1',
  groupName: null,
  createdBy: 'u1',
  joined: [],
  createdAt: '2026-12-09T12:00:00Z',
  ...over,
});

let createMutate: ReturnType<typeof vi.fn>;
let writeText: ReturnType<typeof vi.fn>;

/** `userEvent.setup()` installs its own clipboard stub, so ours goes in AFTER it. */
function installClipboard() {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
}

async function openDialog() {
  const user = userEvent.setup();
  installClipboard();
  render(<InviteLinkDialog groupId="g1" groupName="Lisbon trip" />);
  await user.click(screen.getByRole('button', { name: 'Invite with a link' }));
  const dialog = await screen.findByRole('dialog');
  return { user, dialog };
}

async function createLink() {
  const opened = await openDialog();
  await opened.user.click(within(opened.dialog).getByRole('button', { name: 'Create link' }));
  return opened;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-10T12:00:00Z') });
  createMutate = vi.fn().mockResolvedValue({ invite: invite(), code: CODE, link: LINK });
  useCreateGroupLink.mockReturnValue({ mutateAsync: createMutate, isPending: false });
  writeText = vi.fn().mockResolvedValue(undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  restoreOnLine();
  Reflect.deleteProperty(navigator, 'share');
});

describe('InviteLinkDialog: the choices', () => {
  it('opens with two labelled radio groups and the defaults chosen', async () => {
    const { dialog } = await openDialog();
    const expires = within(dialog).getByRole('radiogroup', { name: 'Expires in' });
    const uses = within(dialog).getByRole('radiogroup', { name: 'Can be used' });
    expect(
      within(expires)
        .getAllByRole('radio')
        .map((r) => r.getAttribute('aria-label')),
    ).toEqual(['1 day', '7 days', '30 days']);
    expect(
      within(uses)
        .getAllByRole('radio')
        .map((r) => r.getAttribute('aria-label')),
    ).toEqual(['Once', '10 times', '50 times']);
    expect(within(expires).getByRole('radio', { name: '7 days' })).toBeChecked();
    expect(within(uses).getByRole('radio', { name: '10 times' })).toBeChecked();
  });

  it('creates with the defaults', async () => {
    await createLink();
    expect(createMutate).toHaveBeenCalledWith({
      groupId: 'g1',
      input: { expiresInDays: 7, maxUses: 10 },
    });
  });

  it('creates with what was chosen', async () => {
    const { user, dialog } = await openDialog();
    await user.click(within(dialog).getByRole('radio', { name: '1 day' }));
    await user.click(within(dialog).getByRole('radio', { name: 'Once' }));
    await user.click(within(dialog).getByRole('button', { name: 'Create link' }));
    expect(createMutate).toHaveBeenCalledWith({
      groupId: 'g1',
      input: { expiresInDays: 1, maxUses: 1 },
    });
  });
});

describe('InviteLinkDialog: the link, shown once', () => {
  it('shows it in a labelled read-only field with the sentence about who can join until when', async () => {
    const { dialog } = await createLink();
    const region = await within(dialog).findByRole('region', { name: 'Your group link' });
    const field = within(region).getByRole('textbox', { name: 'Invite link' });
    expect(field).toHaveValue(LINK);
    expect(field).toHaveAttribute('readonly');
    expect(region).toHaveTextContent(
      'Anyone with this link can join Lisbon trip until 16 Dec. You can turn it off any time.',
    );
    expect(region).toHaveTextContent(/won't be shown again/i);
    expect(within(dialog).queryByRole('radiogroup')).not.toBeInTheDocument();
  });

  it('moves focus to the link and announces the creation exactly once', async () => {
    const { dialog } = await createLink();
    const region = await within(dialog).findByRole('region', { name: 'Your group link' });
    await waitFor(() => expect(region.contains(document.activeElement)).toBe(true));
    expect(notifySuccess).toHaveBeenCalledTimes(1);
    expect(notifySuccess).toHaveBeenCalledWith('Link created');
  });

  it('Copy link copies the link and announces once', async () => {
    const { user, dialog } = await createLink();
    await user.click(await within(dialog).findByRole('button', { name: 'Copy link' }));
    expect(writeText).toHaveBeenCalledWith(LINK);
    expect(notifySuccess).toHaveBeenCalledWith('Link copied');
    expect(notifySuccess).toHaveBeenCalledTimes(2); // created, copied: one each
  });

  it('a failed copy says so once', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    const { user, dialog } = await createLink();
    await user.click(await within(dialog).findByRole('button', { name: 'Copy link' }));
    expect(notifyError).toHaveBeenCalledTimes(1);
    expect(notifyError.mock.calls[0]?.[0]).toMatch(/couldn't copy/i);
  });

  it('Share… opens the share sheet when the device has one; dismissing it is not an error', async () => {
    const share = vi.fn().mockRejectedValue(new DOMException('x', 'AbortError'));
    Object.defineProperty(navigator, 'share', { configurable: true, value: share });
    const { user, dialog } = await createLink();
    await user.click(await within(dialog).findByRole('button', { name: 'Share…' }));
    expect(share).toHaveBeenCalledWith({
      title: 'Join Lisbon trip on JustSplit',
      text: `I'm using JustSplit to split costs. Here's an invitation: ${LINK}`,
    });
    expect(notifyError).not.toHaveBeenCalled();
  });

  it('has no Share… without the API', async () => {
    const { dialog } = await createLink();
    await within(dialog).findByRole('region', { name: 'Your group link' });
    expect(within(dialog).queryByRole('button', { name: 'Share…' })).not.toBeInTheDocument();
  });

  it('Done closes the dialog, and the link is gone for good', async () => {
    const { user, dialog } = await createLink();
    await user.click(await within(dialog).findByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(document.body).not.toHaveTextContent('K7QM');
    await user.click(screen.getByRole('button', { name: 'Invite with a link' }));
    const again = await screen.findByRole('dialog');
    expect(
      within(again).queryByRole('region', { name: 'Your group link' }),
    ).not.toBeInTheDocument();
    expect(within(again).getByRole('button', { name: 'Create link' })).toBeInTheDocument();
  });
});

describe('InviteLinkDialog: errors', () => {
  it('the quota error is one plain sentence in the dialog, with no toast and no link', async () => {
    createMutate.mockRejectedValue(new InviteQuotaError());
    const { dialog } = await createLink();
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(
      "You've used all your invitations. Turn off a link or invitation that hasn't been used yet, or ask for more.",
    );
    expect(alert.textContent).not.toMatch(/invite_quota_exceeded|P0403/);
    expect(notifyError).not.toHaveBeenCalled();
    expect(
      within(dialog).queryByRole('region', { name: 'Your group link' }),
    ).not.toBeInTheDocument();
  });

  it('any other failure is a generic sentence and keeps the choices', async () => {
    createMutate.mockRejectedValue(new Error('boom: sql detail'));
    const { user, dialog } = await openDialog();
    await user.click(within(dialog).getByRole('radio', { name: '30 days' }));
    await user.click(within(dialog).getByRole('button', { name: 'Create link' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/couldn't create the link/i);
    expect(document.body).not.toHaveTextContent('sql detail');
    expect(within(dialog).getByRole('radio', { name: '30 days' })).toBeChecked();
  });

  it('a write refused for being offline gets the shared sentence', async () => {
    createMutate.mockRejectedValue(new OfflineWriteError());
    const { dialog } = await createLink();
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(OFFLINE_SENTENCE);
  });
});

describe('InviteLinkDialog: offline', () => {
  it('the button is blocked and explained, and never opens the dialog', async () => {
    setOnLine(false);
    const user = userEvent.setup();
    render(<InviteLinkDialog groupId="g1" groupName="Lisbon trip" />);
    const button = screen.getByRole('button', { name: 'Invite with a link' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toHaveAttribute('disabled');
    await user.click(button);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('losing the connection while open blocks "Create link" with the sentence beside it', async () => {
    const { user, dialog } = await openDialog();
    setOnLine(false);
    const create = within(dialog).getByRole('button', { name: 'Create link' });
    await waitFor(() => expectBlocked(create));
    await user.click(create);
    expect(createMutate).not.toHaveBeenCalled();
    expect(within(dialog).getByText(OFFLINE_SENTENCE)).toBeInTheDocument();
  });
});
