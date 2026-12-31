// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createCyberEco, memoryStorage, type CyberEco } from '@cyber-eco/sdk';
import { createMockHub, type MockHub } from '@cyber-eco/sdk/testing';

/**
 * ADR 0033: `/profile`'s "CyberEco account" section against the SDK's mock
 * hub (real PKCE, real token exchange), with `getCyberEco` pointed at it.
 */
const h = vi.hoisted(() => ({ eco: null as unknown, fail: false }));
vi.mock('@/lib/cybereco', () => ({
  getCyberEco: () => (h.fail ? Promise.reject(new Error('down')) : Promise.resolve(h.eco)),
}));
const { notifyError } = vi.hoisted(() => ({ notifyError: vi.fn() }));
vi.mock('@/stores/notifications', () => ({ notifyError, notifySuccess: vi.fn() }));

const { CyberEcoConnect } = await import('./CyberEcoConnect');

const REDIRECT = 'https://split.cybere.co/auth/cybereco/';
let hub: MockHub;
let eco: CyberEco;
let navigated: string[];

beforeEach(() => {
  hub = createMockHub({
    user: { sub: 'u-ana', email: 'ana@example.com', name: 'Ana', avatarUrl: null },
    apps: [{ slug: 'justsplit', redirectUris: [REDIRECT] }],
  });
  navigated = [];
  eco = createCyberEco({
    app: 'justsplit',
    redirectUri: REDIRECT,
    fetch: (input, init) => hub.fetch(input, init),
    storage: memoryStorage(),
    transientStorage: memoryStorage(),
    navigate: (url) => void navigated.push(url),
  });
  h.eco = eco;
  h.fail = false;
});

afterEach(() => {
  eco.dispose();
  notifyError.mockReset();
});

describe('CyberEcoConnect', () => {
  it('offers to connect, and sends the person to the hub with a PKCE request that returns to /profile/', async () => {
    render(<CyberEcoConnect />);
    const button = await screen.findByRole('button', { name: 'Connect CyberEco account' });
    await userEvent.click(button);
    await waitFor(() => expect(navigated).toHaveLength(1));
    const url = new URL(navigated[0]!);
    expect(url.pathname).toMatch(/\/oauth\/authorize$/);
    expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  });

  it('shows the connected account and disconnects it on this device only', async () => {
    const back = await hub.signIn(eco);
    expect(back.user.email).toBe('ana@example.com');
    render(<CyberEcoConnect />);
    expect(await screen.findByText('ana@example.com')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Disconnect on this device' }));
    expect(
      await screen.findByRole('button', { name: 'Connect CyberEco account' }),
    ).toBeInTheDocument();
    expect(navigated).toEqual([]); // a local sign-out: the hub session is left alone
  });

  it('says so when CyberEco cannot be reached', async () => {
    h.fail = true;
    render(<CyberEcoConnect />);
    expect(await screen.findByText('CyberEco is not reachable right now.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
