// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import type { InvitePreview } from '@/schemas/invite';
import { InviteCard } from './InviteCard';

/**
 * F10b (spec F10 §3.1, §3.5). Behavior contracts:
 *  - a valid invitation reads "Ana invited you to JustSplit" and says they will be connected with
 *    Ana; the code is shown as accepted context (masked, with a check), with its validity as text;
 *  - a locked invitation names the masked address that is required;
 *  - an invitation that does not work is ONE plain sentence, never revealing more than the server
 *    says, and "isn't valid" covers unknown and wrong codes alike;
 *  - the card is a region labelled "Invitation".
 */
const base = {
  inviterName: 'Ana',
  locked: false,
  maskedEmail: null,
  expiresAt: '2026-12-22T12:00:00+00:00',
  kind: 'app' as const,
  groupName: null,
  memberCount: null,
};
const group = { kind: 'group' as const, groupName: 'Lisbon trip', memberCount: 4 };
const preview = (over: Partial<Extract<InvitePreview, { status: 'ok' }>> = {}): InvitePreview => ({
  status: 'ok',
  ...base,
  ...over,
});
const CODE = 'K7QM-2XRA-9FJD-TW4P';

describe('InviteCard: a valid invitation', () => {
  it('is a region labelled Invitation with the inviter in the heading', () => {
    render(<InviteCard preview={preview()} code={CODE} />);
    const region = screen.getByRole('region', { name: 'Invitation' });
    expect(
      within(region).getByRole('heading', { name: 'Ana invited you to JustSplit' }),
    ).toBeInTheDocument();
    expect(within(region).getByText(/split costs with friends and family/i)).toBeInTheDocument();
    expect(
      within(region).getByText(/you'll be connected with Ana when you join/i),
    ).toBeInTheDocument();
  });

  it('shows the code masked with a check and validity as text, not colour', () => {
    render(<InviteCard preview={preview()} code={CODE} />);
    const region = screen.getByRole('region', { name: 'Invitation' });
    expect(within(region).getByText('K7QM-…-TW4P')).toBeInTheDocument();
    expect(within(region).queryByText(CODE)).not.toBeInTheDocument();
    expect(region).toHaveTextContent(/valid until 22 Dec/i);
    expect(within(region).getByText(/accepted/i)).toBeInTheDocument();
  });

  it('shows an initial for the inviter, hidden from assistive tech', () => {
    render(<InviteCard preview={preview()} code={CODE} />);
    const initial = screen.getByText('A', { selector: '[aria-hidden="true"]' });
    expect(initial).toBeInTheDocument();
  });

  it('names the required address when the invitation is locked', () => {
    render(
      <InviteCard preview={preview({ locked: true, maskedEmail: 'r***@gmail.com' })} code={CODE} />,
    );
    expect(screen.getByRole('region', { name: 'Invitation' })).toHaveTextContent(
      /only for r\*\*\*@gmail\.com/i,
    );
  });

  it('an owner invitation (no named inviter) does not promise a friend', () => {
    render(<InviteCard preview={preview({ inviterName: 'A JustSplit member' })} code={CODE} />);
    expect(
      screen.getByRole('heading', { name: "You're invited to JustSplit" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/you'll be connected with/i)).not.toBeInTheDocument();
  });

  it('uses the heading level it is given (the page decides which is the h1)', () => {
    render(<InviteCard preview={preview()} code={CODE} headingLevel={2} />);
    expect(screen.getByRole('heading', { level: 2 })).toBeInTheDocument();
  });
});

describe('InviteCard: an invitation that does not work', () => {
  const sentence = (status: InvitePreview['status'], name = 'Ana') =>
    ({ status, ...base, inviterName: name }) as InvitePreview;

  it('expired: one sentence naming who to ask', () => {
    render(<InviteCard preview={sentence('expired')} code={CODE} />);
    expect(screen.getByRole('region', { name: 'Invitation' })).toHaveTextContent(
      'This invitation has expired. Ask Ana for a new one.',
    );
  });

  it('used up', () => {
    render(<InviteCard preview={sentence('used_up')} code={CODE} />);
    expect(screen.getByRole('region', { name: 'Invitation' })).toHaveTextContent(
      'This invitation has already been used. Ask Ana for a new one.',
    );
  });

  it('turned off', () => {
    render(<InviteCard preview={sentence('revoked')} code={CODE} />);
    expect(screen.getByRole('region', { name: 'Invitation' })).toHaveTextContent(
      'Ana turned this invitation off. Ask them for a new one.',
    );
  });

  it('invalid: never says whether a code exists', () => {
    render(<InviteCard preview={{ status: 'invalid' }} code={CODE} />);
    const text = screen.getByRole('region', { name: 'Invitation' }).textContent ?? '';
    expect(text).toMatch(/isn't valid/i);
    expect(text).not.toMatch(/exist|unknown|not found|wrong/i);
  });

  it('without a named inviter it says "whoever sent it"', () => {
    render(<InviteCard preview={sentence('expired', 'A JustSplit member')} code={CODE} />);
    expect(screen.getByRole('region', { name: 'Invitation' })).toHaveTextContent(
      'This invitation has expired. Ask whoever sent it for a new one.',
    );
  });

  it('shows no sign-up promise or accepted check', () => {
    render(<InviteCard preview={sentence('used_up')} code={CODE} />);
    expect(screen.queryByText(/connected with/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/accepted/i)).not.toBeInTheDocument();
  });
});

/**
 * F2b (spec F2 §3.2, §7): a group link names the group and the size, and promises no friendship.
 */
describe('InviteCard: a group link', () => {
  it('reads "<Inviter> invited you to join <Group>" with the member count', () => {
    render(<InviteCard preview={preview(group)} code={CODE} />);
    const region = screen.getByRole('region', { name: 'Invitation' });
    expect(
      within(region).getByRole('heading', { name: 'Ana invited you to join Lisbon trip' }),
    ).toBeInTheDocument();
    expect(region).toHaveTextContent('4 members');
  });

  it('says what joining shares, and never promises a connection with the inviter', () => {
    render(<InviteCard preview={preview(group)} code={CODE} />);
    const region = screen.getByRole('region', { name: 'Invitation' });
    expect(region).toHaveTextContent(
      "Members will see your name. You'll see the expenses the group shares with you.",
    );
    expect(region.textContent).not.toMatch(/connected with/i);
    expect(region.textContent).not.toMatch(/friends and family/i);
  });

  it('an anonymous inviter reads "You\'re invited to join <Group>"', () => {
    render(
      <InviteCard preview={preview({ ...group, inviterName: 'A JustSplit member' })} code={CODE} />,
    );
    expect(
      screen.getByRole('heading', { name: "You're invited to join Lisbon trip" }),
    ).toBeInTheDocument();
  });

  it('one member is singular', () => {
    render(<InviteCard preview={preview({ ...group, memberCount: 1 })} code={CODE} />);
    expect(screen.getByRole('region', { name: 'Invitation' })).toHaveTextContent('1 member');
    expect(screen.queryByText(/1 members/)).not.toBeInTheDocument();
  });

  it('keeps the masked code and the validity line', () => {
    render(<InviteCard preview={preview(group)} code={CODE} />);
    const region = screen.getByRole('region', { name: 'Invitation' });
    expect(within(region).getByText('K7QM-…-TW4P')).toBeInTheDocument();
    expect(region).toHaveTextContent(/valid until 22 Dec/i);
  });

  it('a group link that cannot be used reads like any other problem sentence', () => {
    render(
      <InviteCard
        preview={{ ...(preview({ ...group }) as object), status: 'expired' } as InvitePreview}
        code={CODE}
      />,
    );
    expect(screen.getByRole('region', { name: 'Invitation' })).toHaveTextContent(
      'This invitation has expired. Ask Ana for a new one.',
    );
  });
});
