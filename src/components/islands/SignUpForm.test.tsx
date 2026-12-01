// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { signUp, resendConfirmation } = vi.hoisted(() => ({
  signUp: vi.fn(),
  resendConfirmation: vi.fn(),
}));
vi.mock('@/stores/auth', () => ({ signUp, resendConfirmation }));

import SignUpForm from './SignUpForm';

describe('SignUpForm — accessibility (plan B6, axe smoke)', () => {
  it('renders its heading as an h1', () => {
    render(<SignUpForm />);
    expect(
      screen.getByRole('heading', { level: 1, name: /create your account/i }),
    ).toBeInTheDocument();
  });
});

describe('SignUpForm — validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, href: '', search: '', assign: vi.fn() },
    });
  });

  it('shows a validation message and does not sign up when the name is empty', async () => {
    const user = userEvent.setup();
    render(<SignUpForm />);

    await user.type(screen.getByLabelText(/email/i), 'ada@example.com');
    await user.type(screen.getByLabelText(/^password$/i), 'longenoughpw');
    await user.click(screen.getByRole('button', { name: /sign up/i }));

    expect(await screen.findByText(/enter your name/i)).toBeInTheDocument();
    expect(signUp).not.toHaveBeenCalled();
  });
});

describe('SignUpForm — happy path', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, href: '', search: '', assign: vi.fn() },
    });
  });

  it('submits a valid signup, calls signUp and redirects to /', async () => {
    signUp.mockResolvedValue({ needsConfirmation: false });
    const user = userEvent.setup();
    render(<SignUpForm />);

    await user.type(screen.getByLabelText(/name/i), 'Ada');
    await user.type(screen.getByLabelText(/email/i), 'ada@example.com');
    await user.type(screen.getByLabelText(/^password$/i), 'longenoughpw');
    await user.click(screen.getByRole('button', { name: /sign up/i }));

    await waitFor(() =>
      expect(signUp).toHaveBeenCalledWith('ada@example.com', 'longenoughpw', 'Ada'),
    );
    await waitFor(() => expect(window.location.assign).toHaveBeenCalledWith('/'));
  });

  it('asks the person to confirm their email and does not navigate when no session is returned (plan B21q)', async () => {
    signUp.mockResolvedValue({ needsConfirmation: true });
    const user = userEvent.setup();
    render(<SignUpForm />);

    await user.type(screen.getByLabelText(/name/i), 'Ada');
    await user.type(screen.getByLabelText(/email/i), 'ada@example.com');
    await user.type(screen.getByLabelText(/^password$/i), 'longenoughpw');
    await user.click(screen.getByRole('button', { name: /sign up/i }));

    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent(/check your email/i);
    expect(status).toHaveTextContent('ada@example.com');
    expect(status).not.toHaveTextContent(/redirecting/i);
    expect(screen.getByRole('link', { name: /sign in/i })).toBeInTheDocument();
    expect(window.location.assign).not.toHaveBeenCalled();
  });

  it('lets the person resend the confirmation email and says so once, politely (plan B21q)', async () => {
    signUp.mockResolvedValue({ needsConfirmation: true });
    resendConfirmation.mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<SignUpForm />);
    await user.type(screen.getByLabelText(/name/i), 'Ada');
    await user.type(screen.getByLabelText(/email/i), 'ada@example.com');
    await user.type(screen.getByLabelText(/^password$/i), 'longenoughpw');
    await user.click(screen.getByRole('button', { name: /sign up/i }));
    await screen.findByText(/check your email/i);

    await user.click(screen.getByRole('button', { name: /resend/i }));

    expect(resendConfirmation).toHaveBeenCalledWith('ada@example.com');
    expect(await screen.findByText(/sent again/i)).toBeInTheDocument();
    // One status region announces the notice; the resend result is its own, so the notice
    // is not read out a second time when the result appears.
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByText(/sent again/i)).toHaveAttribute('aria-live', 'polite');
  });

  it('tells the person why a resend failed, in plain words', async () => {
    signUp.mockResolvedValue({ needsConfirmation: true });
    resendConfirmation.mockRejectedValue(
      Object.assign(new Error('rate'), { status: 429, code: 'over_email_send_rate_limit' }),
    );
    const user = userEvent.setup();
    render(<SignUpForm />);
    await user.type(screen.getByLabelText(/name/i), 'Ada');
    await user.type(screen.getByLabelText(/email/i), 'ada@example.com');
    await user.type(screen.getByLabelText(/^password$/i), 'longenoughpw');
    await user.click(screen.getByRole('button', { name: /sign up/i }));
    await screen.findByText(/check your email/i);

    await user.click(screen.getByRole('button', { name: /resend/i }));

    expect(await screen.findByText(/too many attempts/i)).toHaveAttribute('aria-live', 'polite');
  });

  it('shows an error message when signUp rejects (e.g. duplicate email)', async () => {
    signUp.mockRejectedValue(new Error('user_already_exists'));
    const user = userEvent.setup();
    render(<SignUpForm />);

    await user.type(screen.getByLabelText(/name/i), 'Ada');
    await user.type(screen.getByLabelText(/email/i), 'ada@example.com');
    await user.type(screen.getByLabelText(/^password$/i), 'longenoughpw');
    await user.click(screen.getByRole('button', { name: /sign up/i }));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(window.location.assign).not.toHaveBeenCalled();
  });
});

describe('SignUpForm — links', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, href: '', search: '', assign: vi.fn() },
    });
  });

  it('renders a "Sign in" link only when signInHref is provided, and no Facebook/Twitter buttons', () => {
    const { rerender } = render(<SignUpForm />);
    expect(screen.queryByRole('link', { name: /sign in/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /facebook/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /twitter/i })).not.toBeInTheDocument();

    rerender(<SignUpForm signInHref="/auth/signin/" />);
    expect(screen.getByRole('link', { name: /sign in/i })).toHaveAttribute('href', '/auth/signin/');
  });
});

/**
 * Plan B20a: sign-up never has a Google button (the sign-in page owns the provider,
 * and it is off by default), with the flag unset or on; email sign-up is the only path.
 */
describe.each(['', 'true'])('SignUpForm — no Google control (PUBLIC_AUTH_GOOGLE=%j)', (flag) => {
  beforeEach(() => vi.stubEnv('PUBLIC_AUTH_GOOGLE', flag));
  afterEach(() => vi.unstubAllEnvs());

  it('renders no Google button, no "or" divider and no Google text', () => {
    render(<SignUpForm signInHref="/auth/signin/" />);
    expect(screen.queryByRole('button', { name: /google/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/google/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/^or$/i)).not.toBeInTheDocument();
  });
});

describe('SignUpForm — honest failures (plan B21b)', () => {
  it('does not say the email may be in use when the server failed', async () => {
    signUp.mockRejectedValue(Object.assign(new Error('x'), { name: 'AuthApiError', status: 500 }));
    const user = userEvent.setup();
    render(<SignUpForm />);
    await user.type(screen.getByLabelText(/name/i), 'Ada');
    await user.type(screen.getByLabelText(/email/i), 'ada@example.com');
    await user.type(screen.getByLabelText(/^password$/i), 'longenoughpw');
    await user.click(screen.getByRole('button', { name: /sign up/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/our side/i);
    expect(alert).not.toHaveTextContent(/already/i);
  });
});
