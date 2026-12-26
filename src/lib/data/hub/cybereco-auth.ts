import type { AuthAdapter, AuthProviderName, AuthUser, ProfileStore } from '@cyber-eco/types';
import type { CyberEco, User } from '@cyber-eco/sdk';

/**
 * Sign-in with CyberEco only, for the hub backend (ADR 0034 §10). The hub owns the account: there is no
 * password here, so signing in, signing up and every account change go to the hub, and the current user's
 * id is the CyberEco account's (`sub`), the id the hub adapter shows as "you" in each group.
 */
export class HubAccountManagedError extends Error {
  constructor(what: string) {
    super(`${what} is done at CyberEco, not in JustSplit.`);
    this.name = 'HubAccountManagedError';
  }
}

function toAuthUser(u: User | null): AuthUser | null {
  if (!u) return null;
  return {
    uid: u.sub,
    email: u.email,
    displayName: u.name,
    photoURL: u.avatarUrl,
    emailVerified: u.email !== null,
  };
}

export class CyberEcoAuthAdapter implements AuthAdapter {
  private current: AuthUser | null = null;

  constructor(private readonly eco: () => Promise<CyberEco>) {}

  /** Goes to the hub; the page unloads, and `/auth/cybereco/` brings the person back to `returnTo`. */
  async signInWithCyberEco(returnTo?: string): Promise<void> {
    await (await this.eco()).auth.signIn(returnTo ? { returnTo } : undefined);
  }

  async signIn(): Promise<AuthUser> {
    await this.signInWithCyberEco();
    throw new HubAccountManagedError('Signing in');
  }
  async signUp(): Promise<AuthUser> {
    await this.signInWithCyberEco();
    throw new HubAccountManagedError('Creating an account');
  }
  async signInWithProvider(_provider: AuthProviderName): Promise<AuthUser> {
    await this.signInWithCyberEco();
    throw new HubAccountManagedError('Signing in');
  }
  async signOut(): Promise<void> {
    await (await this.eco()).auth.signOut();
    this.current = null;
  }
  async resetPassword(): Promise<void> {
    throw new HubAccountManagedError('Changing a password');
  }
  async updatePassword(): Promise<void> {
    throw new HubAccountManagedError('Changing a password');
  }
  async updateDisplayProfile(): Promise<void> {
    throw new HubAccountManagedError('Changing your name or picture');
  }
  getCurrentUser(): AuthUser | null {
    return this.current;
  }
  async getIdToken(): Promise<string | null> {
    return (await this.eco()).auth.getAccessToken();
  }
  onAuthStateChanged(callback: (user: AuthUser | null) => void): () => void {
    let stop: (() => void) | null = null;
    let cancelled = false;
    void this.eco().then(
      (eco) => {
        if (cancelled) return;
        stop = eco.auth.subscribe((u) => {
          this.current = toAuthUser(u);
          callback(this.current);
        });
      },
      () => {
        if (!cancelled) callback(null);
      },
    );
    return () => {
      cancelled = true;
      stop?.();
    };
  }
}

/**
 * Profiles on this device only, for the hub backend: the hub keeps the account (name, email, picture) and
 * JustSplit's own preferences stay in the browser until they move to the hub's App Data `preferences`.
 */
export class LocalProfileStore<T extends object> implements ProfileStore<T> {
  constructor(private readonly prefix = 'justsplit:hub-profile:') {}
  async get(uid: string): Promise<T | null> {
    try {
      const raw = localStorage.getItem(this.prefix + uid);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  }
  async set(uid: string, profile: T): Promise<void> {
    try {
      localStorage.setItem(this.prefix + uid, JSON.stringify(profile));
    } catch {
      // Storage full or disabled: the profile still works for this page view.
    }
  }
  async update(uid: string, partial: Partial<T>): Promise<void> {
    await this.set(uid, { ...((await this.get(uid)) ?? ({} as T)), ...partial });
  }
}
