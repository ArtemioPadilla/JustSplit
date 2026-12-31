// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { signUp, resendConfirmation } = vi.hoisted(() => ({
  signUp: vi.fn(),
  resendConfirmation: vi.fn(),
}));
vi.mock('@/stores/auth', () => ({ signUp, resendConfirmation }));

import SignUpForm from './SignUpForm';

/**
 * F10b (spec F10 §3.1, §4.2): the sign-up form carries the accepted invitation code to the database
 * gate (`options.data.invite_code`, via the store), requires the locked address when the invitation
 * has one, and turns the gate's `invite_required` into friendly words.
 */
const CODE = 'K7QM-2XRA-9FJD-TW4P';
const rejected = Object.assign(new Error('invite_required'), {
  name: 'AuthApiError',
  status: 403,
  code: 'unknown',
});

async function fill(user: ReturnType<typeof userEvent.setup>, email = 'ada@example.com') {
  await user.type(screen.getByLabelText(/name/i), 'Ada');
  await user.type(screen.getByLabelText(/email/i), email);
  await user.type(screen.getByLabelText(/^password$/i), 'longenoughpw');
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, href: '', search: '', assign: vi.fn() },
  });
});

describe('SignUpForm with an invitation', () => {
  it('passes the code to signUp as the 4th argument', async () => {
    signUp.mockResolvedValue({ needsConfirmation: true });
    const user = userEvent.setup();
    render(<SignUpForm inviteCode={CODE} submitLabel="Create account" headingLevel={2} />);
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    await waitFor(() =>
      expect(signUp).toHaveBeenCalledWith('ada@example.com', 'longenoughpw', 'Ada', CODE),
    );
    expect(await screen.findByText(/check your email/i)).toBeInTheDocument();
  });

  it('renders its heading at the level it is given', () => {
    render(<SignUpForm inviteCode={CODE} headingLevel={2} />);
    expect(screen.getByRole('heading', { level: 2, name: /create your account/i })).toBeVisible();
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument();
  });

  it('calls onSignedUp once the account is created (so the stashed code can be dropped)', async () => {
    signUp.mockResolvedValue({ needsConfirmation: true });
    const onSignedUp = vi.fn();
    const user = userEvent.setup();
    render(<SignUpForm inviteCode={CODE} onSignedUp={onSignedUp} />);
    await fill(user);
    await user.click(screen.getByRole('button', { name: /sign up/i }));
    await waitFor(() => expect(onSignedUp).toHaveBeenCalledTimes(1));
  });

  it('maps invite_required to friendly copy and tells the page the invitation was rejected', async () => {
    signUp.mockRejectedValue(rejected);
    const onInviteRejected = vi.fn();
    const user = userEvent.setup();
    render(<SignUpForm inviteCode={CODE} onInviteRejected={onInviteRejected} />);
    await fill(user);
    await user.click(screen.getByRole('button', { name: /sign up/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/invitation/i);
    expect(alert).toHaveTextContent(/ask/i);
    expect(alert.textContent).not.toMatch(/invite_required|403/);
    expect(onInviteRejected).toHaveBeenCalledTimes(1);
    expect(window.location.assign).not.toHaveBeenCalled();
  });

  it('a race (code used up between preview and submit) reads as an invitation problem, not a bad password', async () => {
    signUp.mockRejectedValue(rejected);
    const user = userEvent.setup();
    render(<SignUpForm inviteCode={CODE} />);
    await fill(user);
    await user.click(screen.getByRole('button', { name: /sign up/i }));
    expect(await screen.findByRole('alert')).not.toHaveTextContent(/email may already be in use/i);
  });
});

describe('SignUpForm with a locked invitation', () => {
  it('says which address is required and blocks another one before asking the server', async () => {
    const user = userEvent.setup();
    render(<SignUpForm inviteCode={CODE} lockedMask="r***@gmail.com" />);
    expect(screen.getByLabelText(/email/i)).toHaveAccessibleDescription(
      /only for r\*\*\*@gmail\.com/i,
    );
    await fill(user, 'ana@gmail.com');
    await user.click(screen.getByRole('button', { name: /sign up/i }));
    expect(await screen.findByText(/this invitation is for r\*\*\*@gmail\.com/i)).toBeVisible();
    expect(signUp).not.toHaveBeenCalled();
  });

  it('lets the matching address through', async () => {
    signUp.mockResolvedValue({ needsConfirmation: true });
    const user = userEvent.setup();
    render(<SignUpForm inviteCode={CODE} lockedMask="r***@gmail.com" />);
    await fill(user, 'Rosa@Gmail.com');
    await user.click(screen.getByRole('button', { name: /sign up/i }));
    await waitFor(() => expect(signUp).toHaveBeenCalled());
  });
});

describe('SignUpForm without an invitation (unchanged contract)', () => {
  it('calls signUp with exactly three arguments', async () => {
    signUp.mockResolvedValue({ needsConfirmation: false });
    const user = userEvent.setup();
    render(<SignUpForm />);
    await fill(user);
    await user.click(screen.getByRole('button', { name: /sign up/i }));
    await waitFor(() =>
      expect(signUp).toHaveBeenCalledWith('ada@example.com', 'longenoughpw', 'Ada'),
    );
  });
});
