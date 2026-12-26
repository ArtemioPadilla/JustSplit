// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { CyberEco, User } from '@cyber-eco/sdk';
import { CyberEcoAuthAdapter, HubAccountManagedError, LocalProfileStore } from './cybereco-auth';

function fakeEco(initial: User | null) {
  let user = initial;
  const listeners = new Set<(u: User | null) => void>();
  const eco = {
    auth: {
      get user() {
        return user;
      },
      signIn: vi.fn(async () => {}),
      signOut: vi.fn(async () => {
        user = null;
        listeners.forEach((l) => l(null));
      }),
      getAccessToken: vi.fn(async () => (user ? 'token-1' : null)),
      subscribe: (l: (u: User | null) => void) => {
        listeners.add(l);
        l(user);
        return () => listeners.delete(l);
      },
    },
  } as unknown as CyberEco;
  return { eco, signIn: eco.auth.signIn as ReturnType<typeof vi.fn> };
}

const ANA: User = { sub: 'sub-ana', email: 'ana@example.test', name: 'Ana', avatarUrl: null };

describe('CyberEcoAuthAdapter', () => {
  it('reports the CyberEco account as the current user, by its sub', async () => {
    const { eco } = fakeEco(ANA);
    const adapter = new CyberEcoAuthAdapter(async () => eco);
    const seen: Array<string | null> = [];
    const stop = adapter.onAuthStateChanged((u) => seen.push(u?.uid ?? null));
    await vi.waitFor(() => expect(seen).toEqual(['sub-ana']));
    expect(adapter.getCurrentUser()).toMatchObject({
      uid: 'sub-ana',
      email: 'ana@example.test',
      displayName: 'Ana',
    });
    expect(await adapter.getIdToken()).toBe('token-1');
    await adapter.signOut();
    expect(seen).toEqual(['sub-ana', null]);
    expect(adapter.getCurrentUser()).toBeNull();
    stop();
  });

  it('sends sign-in and sign-up to the hub, with where to come back', async () => {
    const { eco, signIn } = fakeEco(null);
    const adapter = new CyberEcoAuthAdapter(async () => eco);
    await adapter.signInWithCyberEco('/groups/');
    expect(signIn).toHaveBeenLastCalledWith({ returnTo: '/groups/' });
    await expect(adapter.signIn()).rejects.toBeInstanceOf(HubAccountManagedError);
    await expect(adapter.signUp()).rejects.toBeInstanceOf(HubAccountManagedError);
    await expect(adapter.updatePassword()).rejects.toThrow(/CyberEco/);
  });
});

describe('LocalProfileStore', () => {
  it('keeps a profile per account on this device', async () => {
    const store = new LocalProfileStore<{ name: string; currency?: string }>('test:');
    expect(await store.get('sub-ana')).toBeNull();
    await store.set('sub-ana', { name: 'Ana' });
    await store.update('sub-ana', { currency: 'MXN' });
    expect(await store.get('sub-ana')).toEqual({ name: 'Ana', currency: 'MXN' });
    expect(await store.get('sub-beto')).toBeNull();
  });
});
