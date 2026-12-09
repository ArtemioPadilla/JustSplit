// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';

const { completeOAuthSignIn, claimInviteAfterSignIn } = vi.hoisted(() => ({
  completeOAuthSignIn: vi.fn(),
  claimInviteAfterSignIn: vi.fn(),
}));
vi.mock('@/stores/auth', () => ({ completeOAuthSignIn }));
vi.mock('@/lib/invite-claim', () => ({ claimInviteAfterSignIn }));

import AuthCallbackIsland from './AuthCallbackIsland';

/**
 * `/auth/callback.astro` (plan B4): waits for supabase-js to finish the PKCE
 * exchange, then navigates to the stashed `next` (validated by `safeNext`
 * inside `completeOAuthSignIn`) through `withBase`. Navigating before the
 * exchange settles would abort it and lose the sign-in.
 */
describe('AuthCallbackIsland', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    claimInviteAfterSignIn.mockResolvedValue(undefined);
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, replace: vi.fn() },
    });
  });

  it('does not navigate until the sign-in has completed', async () => {
    let finish!: (target: string) => void;
    completeOAuthSignIn.mockReturnValue(new Promise<string>((r) => (finish = r)));
    render(<AuthCallbackIsland />);
    await Promise.resolve();
    expect(window.location.replace).not.toHaveBeenCalled();
    finish('/expenses/list');
    await waitFor(() => expect(window.location.replace).toHaveBeenCalledWith('/expenses/list'));
  });

  it('navigates to the target completeOAuthSignIn returns (the sign-in page on failure)', async () => {
    completeOAuthSignIn.mockResolvedValue('/auth/signin/');
    render(<AuthCallbackIsland />);
    await waitFor(() => expect(window.location.replace).toHaveBeenCalledWith('/auth/signin/'));
    expect(claimInviteAfterSignIn).not.toHaveBeenCalled();
  });

  it('claims the invitation after the session exists and before leaving (F10b)', async () => {
    const order: string[] = [];
    completeOAuthSignIn.mockImplementation(async () => {
      order.push('session');
      return '/';
    });
    claimInviteAfterSignIn.mockImplementation(async () => {
      order.push('claim');
    });
    (window.location.replace as ReturnType<typeof vi.fn>).mockImplementation(() => {
      order.push('navigate');
    });
    render(<AuthCallbackIsland />);
    await waitFor(() => expect(window.location.replace).toHaveBeenCalledWith('/'));
    expect(order).toEqual(['session', 'claim', 'navigate']);
  });

  it('a claim that fails never keeps the person from getting in', async () => {
    completeOAuthSignIn.mockResolvedValue('/');
    claimInviteAfterSignIn.mockRejectedValue(new Error('network'));
    render(<AuthCallbackIsland />);
    await waitFor(() => expect(window.location.replace).toHaveBeenCalledWith('/'));
  });
});
