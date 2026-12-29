// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ signIn: vi.fn(async () => {}) }));
vi.mock('@/stores/auth', () => ({ signInWithCyberEco: h.signIn }));

const { default: CyberEcoSignIn } = await import('./CyberEcoSignIn');
const { markSignedOut } = await import('@/lib/cybereco-auto-signin');

beforeEach(() => {
  sessionStorage.clear();
  h.signIn.mockClear();
  window.history.replaceState(null, '', '/auth/signin/?next=/groups/');
});

describe('CyberEcoSignIn', () => {
  it('goes to CyberEco by itself on sign-in, keeping where the person was going', async () => {
    await act(async () => {
      render(<CyberEcoSignIn heading="Welcome back" intent="signin" />);
    });
    expect(h.signIn).toHaveBeenCalledTimes(1);
    expect(h.signIn).toHaveBeenCalledWith('/groups/');
  });

  it('does not go by itself right after signing out; the button still works', async () => {
    markSignedOut();
    await act(async () => {
      render(<CyberEcoSignIn heading="Welcome back" intent="signin" />);
    });
    expect(h.signIn).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue with CyberEco' }));
    });
    expect(h.signIn).toHaveBeenCalledTimes(1);
  });

  it('tries by itself only once a minute, so a failed return never loops', async () => {
    await act(async () => {
      render(<CyberEcoSignIn heading="Welcome back" intent="signin" />);
    });
    await act(async () => {
      render(<CyberEcoSignIn heading="Welcome back" intent="signin" />);
    });
    expect(h.signIn).toHaveBeenCalledTimes(1);
  });

  it('sign-up waits for the button', async () => {
    await act(async () => {
      render(<CyberEcoSignIn heading="Create your account" intent="signup" />);
    });
    expect(h.signIn).not.toHaveBeenCalled();
  });
});
