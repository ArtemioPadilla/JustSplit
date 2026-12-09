// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AppInvite } from '@/schemas/invite';
import type { WriteState } from '@/lib/use-can-write';
import { InviteRow } from './InviteRow';

/**
 * F10b (spec F10 §3.3, §3.5). Behavior contracts:
 *  - each invitation is a list item whose status is a sentence;
 *  - "Turn off" names the invitation and asks once before it acts;
 *  - a blocked write (offline) stays focusable and described, never a bare `disabled`;
 *  - an expired invitation offers "Create a new one".
 */
const NOW = new Date('2026-12-10T12:00:00Z');
const invite = (over: Partial<AppInvite> = {}): AppInvite => ({
  id: 'inv-1',
  label: 'Mamá',
  lockedEmail: null,
  expiresAt: '2026-12-22T12:00:00Z',
  maxUses: 1,
  uses: 0,
  revokedAt: null,
  groupId: null,
  groupName: null,
  createdBy: null,
  joined: [],
  createdAt: '2026-12-08T12:00:00Z',
  ...over,
});
const online: WriteState = { canWrite: true, noticeId: 'n', blocked: undefined };
const offline: WriteState = {
  canWrite: false,
  noticeId: 'n',
  blocked: { 'aria-disabled': true, 'aria-describedby': 'n' },
};

const renderRow = (over: Partial<AppInvite>, write = online, extra = {}) =>
  render(
    <ul>
      <InviteRow
        invite={invite(over)}
        now={NOW}
        write={write}
        onRevoke={vi.fn()}
        onCreateAnother={vi.fn()}
        {...extra}
      />
    </ul>,
  );

afterEach(() => vi.restoreAllMocks());

describe('InviteRow statuses', () => {
  it('waiting shows when it expires and offers Turn off', () => {
    renderRow({});
    const item = screen.getByRole('listitem');
    expect(item).toHaveTextContent('Mamá');
    expect(item).toHaveTextContent(/Waiting · expires 22 Dec/);
    expect(
      screen.getByRole('button', { name: 'Turn off the invitation for Mamá' }),
    ).toBeInTheDocument();
  });

  it('used (nobody named yet) says they still have to confirm their email', () => {
    renderRow({ uses: 1 });
    expect(screen.getByRole('listitem')).toHaveTextContent(
      'Used · waiting for them to confirm their email',
    );
    expect(screen.queryByRole('button', { name: /turn off/i })).not.toBeInTheDocument();
  });

  it('joined names the friend and links to their page', () => {
    renderRow({ uses: 1, joined: [{ userId: 'u-rosa', name: 'Rosa Padilla' }] });
    expect(screen.getByRole('listitem')).toHaveTextContent(
      "Joined · you're now friends with Rosa Padilla",
    );
    expect(screen.getByRole('link', { name: 'Rosa Padilla' })).toHaveAttribute(
      'href',
      '/friends/u-rosa',
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('expired offers a new one', () => {
    renderRow({ expiresAt: '2026-12-01T12:00:00Z' });
    expect(screen.getByRole('listitem')).toHaveTextContent(/Expired 1 Dec/);
    expect(screen.getByRole('button', { name: 'Create a new one for Mamá' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /turn off/i })).not.toBeInTheDocument();
  });

  it('turned off has no actions', () => {
    renderRow({ revokedAt: '2026-12-09T12:00:00Z' });
    expect(screen.getByRole('listitem')).toHaveTextContent(/Turned off/);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('an unlabelled invitation is named by its creation date', () => {
    renderRow({ label: null });
    expect(screen.getByRole('listitem')).toHaveTextContent(/Invitation from 8 Dec/);
    expect(
      screen.getByRole('button', { name: 'Turn off the invitation created on 8 Dec' }),
    ).toBeInTheDocument();
  });

  it('a locked invitation says whom it is for', () => {
    renderRow({ lockedEmail: 'rosa@gmail.com' });
    expect(screen.getByRole('listitem')).toHaveTextContent(/Only for rosa@gmail\.com/);
  });
});

describe('InviteRow: Turn off', () => {
  it('asks once, then revokes by id; "Keep it" backs out', async () => {
    const onRevoke = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderRow({}, online, { onRevoke });

    await user.click(screen.getByRole('button', { name: 'Turn off the invitation for Mamá' }));
    expect(onRevoke).not.toHaveBeenCalled();
    expect(screen.getByText(/stops working right away/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(onRevoke).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Turn off the invitation for Mamá' })).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Turn off the invitation for Mamá' }));
    await user.click(screen.getByRole('button', { name: 'Yes, turn off the invitation for Mamá' }));
    expect(onRevoke).toHaveBeenCalledTimes(1);
    expect(onRevoke).toHaveBeenCalledWith('inv-1');
  });

  it('offline: blocked, described, focusable, and does nothing', async () => {
    const onRevoke = vi.fn();
    const user = userEvent.setup();
    document.body.insertAdjacentHTML('beforeend', '<p id="n">offline sentence</p>');
    renderRow({}, offline, { onRevoke });
    const button = screen.getByRole('button', { name: 'Turn off the invitation for Mamá' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toHaveAttribute('disabled');
    expect(button).toHaveAccessibleDescription('offline sentence');
    await user.click(button);
    expect(screen.queryByText(/stops working right away/i)).not.toBeInTheDocument();
    expect(onRevoke).not.toHaveBeenCalled();
    document.getElementById('n')?.remove();
  });
});

describe('InviteRow: create a new one', () => {
  it('hands the label back so the form can start from it', async () => {
    const onCreateAnother = vi.fn();
    const user = userEvent.setup();
    renderRow({ expiresAt: '2026-12-01T12:00:00Z' }, online, { onCreateAnother });
    await user.click(screen.getByRole('button', { name: 'Create a new one for Mamá' }));
    expect(onCreateAnother).toHaveBeenCalledWith('Mamá');
  });
});

/**
 * F2c (spec F2 §3.3): a group link on `/invites` names its group and reads as group members, not as a
 * friend invitation. It counts against the quota like any invitation, which the page header already says.
 */
describe('InviteRow: a group link', () => {
  const link = { groupId: 'g1', groupName: 'Lisbon trip', label: null, maxUses: 10, uses: 3 };

  it('is titled by its group and says how many have used it', () => {
    renderRow(link);
    const item = screen.getByRole('listitem');
    expect(item).toHaveTextContent('Link to Lisbon trip');
    expect(item).toHaveTextContent('3 of 10 used · expires 22 Dec');
    expect(item).not.toHaveTextContent('Invitation from');
  });

  it('keeps the label when there is one, beside the group', () => {
    renderRow({ ...link, label: 'Flatmates' });
    const item = screen.getByRole('listitem');
    expect(item).toHaveTextContent('Link to Lisbon trip');
    expect(item).toHaveTextContent('Flatmates');
  });

  it('turns off by a name that says which group', () => {
    renderRow(link);
    expect(
      screen.getByRole('button', { name: 'Turn off the link to Lisbon trip created on 8 Dec' }),
    ).toBeInTheDocument();
  });

  it('names who joined as group members, with no friend wording and no friend links', () => {
    renderRow({
      ...link,
      joined: [
        { userId: 'u-ana', name: 'Ana' },
        { userId: 'u-beto', name: 'Beto' },
      ],
    });
    const item = screen.getByRole('listitem');
    expect(item).toHaveTextContent('Joined Lisbon trip: Ana, Beto');
    expect(item).not.toHaveTextContent(/friends/i);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('a used-up link says so in group terms', () => {
    renderRow({ ...link, uses: 10 });
    const item = screen.getByRole('listitem');
    expect(item).toHaveTextContent('Used up · 10 of 10 used');
    expect(item).not.toHaveTextContent(/confirm their email/i);
  });

  it('does not offer a new one on an expired link (the group page makes those)', () => {
    renderRow({ ...link, expiresAt: '2026-12-01T12:00:00Z' });
    expect(screen.getByRole('listitem')).toHaveTextContent(/Expired 1 Dec/);
    expect(screen.queryByRole('button', { name: /create a new one/i })).not.toBeInTheDocument();
  });

  it('survives a group the viewer can no longer name', () => {
    renderRow({ ...link, groupName: null });
    expect(screen.getByRole('listitem')).toHaveTextContent('Link to a group');
  });
});
