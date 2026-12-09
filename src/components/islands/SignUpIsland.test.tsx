// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { signUp, resendConfirmation, preview } = vi.hoisted(() => ({
  signUp: vi.fn(),
  resendConfirmation: vi.fn(),
  preview: vi.fn(),
}));
vi.mock('@/stores/auth', () => ({ signUp, resendConfirmation }));
vi.mock('@/lib/data/repos/invites', () => ({ preview }));

import SignUpIsland from './SignUpIsland';

/**
 * F10b (spec F10 §3.1, §3.2, §3.5): `/auth/signup/` is the invitation gate's front door.
 * Behavior contracts:
 *  - with `#invite=CODE` the island previews the code, shows "Ana invited you to JustSplit" and the
 *    account form, keeps the code in sessionStorage and removes it from the address bar;
 *  - every non-ok preview is one plain sentence plus the invite-only state (no form);
 *  - with no code it says JustSplit is invite-only, takes a code, and only then shows the form;
 *  - no waiting list; "Already have an account? Sign in" is always there;
 *  - the preview result is announced once, through one polite region.
 */
const CODE = 'K7QM-2XRA-9FJD-TW4P';
const SIGN_IN = '/auth/signin/';
const ok = (over: Record<string, unknown> = {}) => ({
  status: 'ok' as const,
  inviterName: 'Ana',
  locked: false,
  maskedEmail: null,
  expiresAt: '2026-12-22T12:00:00+00:00',
  ...over,
});

function openAt(url: string) {
  window.history.replaceState({}, '', url);
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  preview.mockResolvedValue(ok());
  openAt('/auth/signup/');
});
afterEach(() => openAt('/'));

describe('with an invitation link', () => {
  beforeEach(() => openAt(`/auth/signup/#invite=${CODE.toLowerCase()}`));

  it('previews the code, shows who invited you and the account form', async () => {
    render(<SignUpIsland signInHref={SIGN_IN} />);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Ana invited you to JustSplit' }),
    ).toBeInTheDocument();
    expect(preview).toHaveBeenCalledWith(CODE);
    expect(screen.getByText(/you'll be connected with Ana when you join/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^name$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^email$/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create account' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Invitation' })).toHaveTextContent(/valid until/i);
  });

  it('has exactly one h1 and the code is not a form field', async () => {
    render(<SignUpIsland signInHref={SIGN_IN} />);
    await screen.findByRole('button', { name: 'Create account' });
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.queryByLabelText(/invitation code/i)).not.toBeInTheDocument();
  });

  it('keeps the code in sessionStorage and removes the fragment from the URL', async () => {
    render(<SignUpIsland signInHref={SIGN_IN} />);
    await screen.findByRole('button', { name: 'Create account' });
    expect(sessionStorage.getItem('justsplit:invite-code')).toBe(CODE);
    expect(window.location.hash).toBe('');
  });

  it('after a reload (fragment gone) the stashed code is used', async () => {
    const first = render(<SignUpIsland signInHref={SIGN_IN} />);
    await screen.findByRole('button', { name: 'Create account' });
    first.unmount();
    preview.mockClear();
    render(<SignUpIsland signInHref={SIGN_IN} />);
    await screen.findByRole('button', { name: 'Create account' });
    expect(preview).toHaveBeenCalledWith(CODE);
  });

  it('signs up with the code, then shows the check-your-email notice and drops the stash', async () => {
    signUp.mockResolvedValue({ needsConfirmation: true });
    const user = userEvent.setup();
    render(<SignUpIsland signInHref={SIGN_IN} />);
    await screen.findByRole('button', { name: 'Create account' });
    await user.type(screen.getByLabelText(/^name$/i), 'Beto');
    await user.type(screen.getByLabelText(/^email$/i), 'beto@example.com');
    await user.type(screen.getByLabelText(/^password$/i), 'longenoughpw');
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    await waitFor(() =>
      expect(signUp).toHaveBeenCalledWith('beto@example.com', 'longenoughpw', 'Beto', CODE),
    );
    expect(await screen.findByText(/check your email/i)).toBeInTheDocument();
    expect(sessionStorage.getItem('justsplit:invite-code')).toBeNull();
  });

  it('announces the preview once, in one polite region', async () => {
    render(<SignUpIsland signInHref={SIGN_IN} />);
    await screen.findByRole('button', { name: 'Create account' });
    const regions = screen.getAllByRole('status');
    expect(regions).toHaveLength(1);
    expect(regions[0]).toHaveTextContent(/Ana invited you/i);
    expect(preview).toHaveBeenCalledTimes(1);
  });

  it('a group link is announced and shown as joining the group, not as an invitation to JustSplit (F2b)', async () => {
    preview.mockResolvedValue(ok({ kind: 'group', groupName: 'Lisbon trip', memberCount: 4 }));
    render(<SignUpIsland signInHref={SIGN_IN} />);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Ana invited you to join Lisbon trip' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Invitation accepted. Ana invited you to join Lisbon trip.',
    );
    expect(screen.queryByText(/connected with/i)).not.toBeInTheDocument();
  });

  it('a locked invitation shows the masked address and asks for that one', async () => {
    preview.mockResolvedValue(ok({ locked: true, maskedEmail: 'r***@gmail.com' }));
    const user = userEvent.setup();
    render(<SignUpIsland signInHref={SIGN_IN} />);
    await screen.findByRole('button', { name: 'Create account' });
    expect(screen.getByRole('region', { name: 'Invitation' })).toHaveTextContent(
      /only for r\*\*\*@gmail\.com/i,
    );
    await user.type(screen.getByLabelText(/^name$/i), 'Beto');
    await user.type(screen.getByLabelText(/^email$/i), 'beto@example.com');
    await user.type(screen.getByLabelText(/^password$/i), 'longenoughpw');
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    expect(signUp).not.toHaveBeenCalled();
  });

  it('a code used up between preview and submit turns into the used-up message', async () => {
    signUp.mockRejectedValue(
      Object.assign(new Error('invite_required'), { name: 'AuthApiError', status: 403 }),
    );
    const user = userEvent.setup();
    render(<SignUpIsland signInHref={SIGN_IN} />);
    await screen.findByRole('button', { name: 'Create account' });
    preview.mockResolvedValue({ ...ok(), status: 'used_up' });
    await user.type(screen.getByLabelText(/^name$/i), 'Beto');
    await user.type(screen.getByLabelText(/^email$/i), 'beto@example.com');
    await user.type(screen.getByLabelText(/^password$/i), 'longenoughpw');
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    expect(
      await screen.findByText('This invitation has already been used. Ask Ana for a new one.'),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/^password$/i)).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /invite-only for now/i })).toBeInTheDocument();
  });
});

describe.each([
  ['expired', 'This invitation has expired. Ask Ana for a new one.'],
  ['used_up', 'This invitation has already been used. Ask Ana for a new one.'],
  ['revoked', 'Ana turned this invitation off. Ask them for a new one.'],
] as const)('a %s invitation', (status, sentence) => {
  beforeEach(() => {
    openAt(`/auth/signup/#invite=${CODE}`);
    preview.mockResolvedValue({ ...ok(), status });
  });

  it('says so in one sentence and falls back to the invite-only state, with no form', async () => {
    render(<SignUpIsland signInHref={SIGN_IN} />);
    expect(await screen.findByText(sentence)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: /invite-only for now/i })).toBeVisible();
    expect(screen.getByLabelText(/invitation code/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^password$/i)).not.toBeInTheDocument();
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });
});

describe('an invalid code in the link', () => {
  it('is "isn\'t valid" and the invite-only state', async () => {
    openAt(`/auth/signup/#invite=ZZZZ`);
    preview.mockResolvedValue({ status: 'invalid' });
    render(<SignUpIsland signInHref={SIGN_IN} />);
    expect(await screen.findByRole('region', { name: 'Invitation' })).toHaveTextContent(
      /isn't valid/i,
    );
    expect(screen.getByLabelText(/invitation code/i)).toBeInTheDocument();
  });
});

describe('an invitation link opened in the tab that is already on the page', () => {
  it('only the fragment changes, so the island follows hashchange to the new invitation', async () => {
    render(<SignUpIsland signInHref={SIGN_IN} />);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'JustSplit is invite-only for now' }),
    ).toBeInTheDocument();
    expect(preview).not.toHaveBeenCalled();

    window.location.hash = `#invite=${CODE}`;
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Ana invited you to JustSplit' }),
    ).toBeInTheDocument();
    expect(preview).toHaveBeenCalledWith(CODE);
    expect(window.location.hash).toBe('');
    expect(sessionStorage.getItem('justsplit:invite-code')).toBe(CODE);
  });

  it('clearing the fragment does nothing', async () => {
    render(<SignUpIsland signInHref={SIGN_IN} />);
    await screen.findByLabelText(/invitation code/i);
    window.location.hash = '';
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(preview).not.toHaveBeenCalled();
  });
});

describe('with no invitation', () => {
  it('says JustSplit is invite-only, offers the code field and sign in, and promises nothing else', async () => {
    render(<SignUpIsland signInHref={SIGN_IN} />);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'JustSplit is invite-only for now' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/opening it to friends and family first/i)).toBeInTheDocument();
    expect(screen.getByText(/ask them for an invitation link/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/invitation code/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', SIGN_IN);
    expect(screen.queryByLabelText(/^email$/i)).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/waitlist|waiting list|notify me/i);
    expect(preview).not.toHaveBeenCalled();
  });

  it('Continue previews a typed code and then shows the form', async () => {
    const user = userEvent.setup();
    render(<SignUpIsland signInHref={SIGN_IN} />);
    await user.type(await screen.findByLabelText(/invitation code/i), 'k7qm2xra9fjdtw4p');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(preview).toHaveBeenCalledWith(CODE);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Ana invited you to JustSplit' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create account' })).toBeInTheDocument();
  });

  it('Enter in the field continues too', async () => {
    const user = userEvent.setup();
    render(<SignUpIsland signInHref={SIGN_IN} />);
    await user.type(await screen.findByLabelText(/invitation code/i), `${CODE}{Enter}`);
    await waitFor(() => expect(preview).toHaveBeenCalledWith(CODE));
  });

  it('an unfinished code is a message next to the field, with no request', async () => {
    const user = userEvent.setup();
    render(<SignUpIsland signInHref={SIGN_IN} />);
    const input = await screen.findByLabelText(/invitation code/i);
    await user.type(input, 'k7qm');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(preview).not.toHaveBeenCalled();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription(/all 16 characters/i);
  });

  it('a code that does not work is one sentence under the field, and the field keeps what was typed', async () => {
    preview.mockResolvedValue({ status: 'invalid' });
    const user = userEvent.setup();
    render(<SignUpIsland signInHref={SIGN_IN} />);
    const input = await screen.findByLabelText(/invitation code/i);
    await user.type(input, 'k7qm2xra9fjdtw4p');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText(/isn't valid/i)).toBeInTheDocument();
    expect(input).toHaveValue(CODE);
    expect(screen.queryByLabelText(/^password$/i)).not.toBeInTheDocument();
  });

  it('when the check itself fails (no network) it says so and lets the person retry', async () => {
    preview.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const user = userEvent.setup();
    render(<SignUpIsland signInHref={SIGN_IN} />);
    await user.type(await screen.findByLabelText(/invitation code/i), CODE);
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText(/couldn't check your invitation/i)).toBeInTheDocument();
    expect(screen.queryByText(/isn't valid/i)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Ana invited you to JustSplit' }),
    ).toBeInTheDocument();
  });

  it('a link whose check fails keeps the code and offers a retry instead of the invite-only wall', async () => {
    openAt(`/auth/signup/#invite=${CODE}`);
    preview.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const user = userEvent.setup();
    render(<SignUpIsland signInHref={SIGN_IN} />);
    expect(await screen.findByText(/couldn't check your invitation/i)).toBeInTheDocument();
    expect(sessionStorage.getItem('justsplit:invite-code')).toBe(CODE);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Ana invited you to JustSplit' }),
    ).toBeInTheDocument();
  });

  it('has the page region for the invite-only copy and no live region noise', async () => {
    render(<SignUpIsland signInHref={SIGN_IN} />);
    await screen.findByLabelText(/invitation code/i);
    expect(within(document.body).queryAllByRole('alert')).toHaveLength(0);
  });
});
