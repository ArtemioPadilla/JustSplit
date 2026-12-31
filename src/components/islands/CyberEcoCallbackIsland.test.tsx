// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

/** ADR 0033: `/auth/cybereco/` finishes the hub sign-in and goes back to a SAFE page only. */
const h = vi.hoisted(() => ({ handleCallback: vi.fn() }));
vi.mock('@/lib/cybereco', () => ({
  getCyberEco: () => Promise.resolve({ auth: { handleCallback: h.handleCallback } }),
}));

const { default: CyberEcoCallbackIsland } = await import('./CyberEcoCallbackIsland');

let replace: ReturnType<typeof vi.fn>;
const real = window.location;

beforeEach(() => {
  replace = vi.fn();
  Object.defineProperty(window, 'location', { configurable: true, value: { ...real, replace } });
});

afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: real });
  h.handleCallback.mockReset();
});

describe('CyberEcoCallbackIsland', () => {
  it('returns to the page the sign-in started from', async () => {
    h.handleCallback.mockResolvedValue({ user: { sub: 'u' }, returnTo: '/profile/' });
    render(<CyberEcoCallbackIsland />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/profile/'));
  });

  it('never follows a returnTo outside the app', async () => {
    h.handleCallback.mockResolvedValue({ user: { sub: 'u' }, returnTo: '//evil.example/x' });
    render(<CyberEcoCallbackIsland />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/'));
  });

  it('says the account could not be connected when the exchange fails', async () => {
    h.handleCallback.mockRejectedValue(new Error('invalid_state'));
    render(<CyberEcoCallbackIsland />);
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be connected');
    expect(replace).not.toHaveBeenCalled();
  });
});
