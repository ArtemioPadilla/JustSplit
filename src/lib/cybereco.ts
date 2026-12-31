/**
 * "Connect your CyberEco account" (ADR 0033, step 1 of the move to the
 * CyberEco hub's groups).
 *
 * JustSplit keeps its own sign-in and its own database. This only lets a
 * signed-in person also sign in to CyberEco from `/profile`, which creates or
 * reuses their CyberEco account, so that a later step can copy their groups
 * into the hub under that account. Nothing here reads or writes JustSplit
 * data, and nothing is stored about the CyberEco account in JustSplit's
 * database: the copy matches accounts by verified email on the server side.
 *
 * Off unless the build sets `PUBLIC_CYBERECO_CONNECT=true` (read at call
 * time, like `PUBLIC_AUTH_GOOGLE`, so the disabled branch is dead code in a
 * build). The SDK is loaded with `import()` on first use, so it never
 * counts toward a page's static JS budget.
 */
import type { CyberEco } from '@cyber-eco/sdk';

/** The hub this build talks to; https only (http only on loopback, checked by the SDK too). */
export const DEFAULT_CYBERECO_HUB_URL = 'https://cybere.co';

/** Path the hub sends the person back to (registered in the hub's `platform/apps/justsplit.json`). */
export const CYBERECO_CALLBACK_PATH = '/auth/cybereco/';

/** Pure resolvers, unit-testable without `import.meta.env`. */
export function resolveCyberEcoConnect(value: string | undefined): boolean {
  return value === 'true';
}

export function resolveCyberEcoHubUrl(value: string | undefined): string {
  return value && value !== '' ? value : DEFAULT_CYBERECO_HUB_URL;
}

/**
 * The registry slug for this origin: the development client (`justsplit-dev`,
 * `http://localhost:4321`) on loopback, the production app everywhere else.
 */
export function cyberEcoAppFor(origin: string): 'justsplit' | 'justsplit-dev' {
  try {
    const { hostname } = new URL(origin);
    return hostname === 'localhost' || hostname === '127.0.0.1' ? 'justsplit-dev' : 'justsplit';
  } catch {
    return 'justsplit';
  }
}

export function isCyberEcoConnectEnabled(): boolean {
  return resolveCyberEcoConnect(import.meta.env.PUBLIC_CYBERECO_CONNECT as string | undefined);
}

let instance: Promise<CyberEco> | null = null;

/** The page's one CyberEco client, created on first use. Throws when the feature is off. */
export function getCyberEco(): Promise<CyberEco> {
  if (!isCyberEcoConnectEnabled()) {
    return Promise.reject(new Error('CyberEco connect is not enabled in this build'));
  }
  instance ??= import('@cyber-eco/sdk')
    .then(({ createCyberEco }) => {
      const origin = window.location.origin;
      return createCyberEco({
        app: cyberEcoAppFor(origin),
        redirectUri: new URL(CYBERECO_CALLBACK_PATH, origin).href,
        hubUrl: resolveCyberEcoHubUrl(
          import.meta.env.PUBLIC_CYBERECO_HUB_URL as string | undefined,
        ),
      });
    })
    .catch((err: unknown) => {
      instance = null; // a failed load (offline, bad config) is retried next time
      throw err;
    });
  return instance;
}

/** Test hook: forget the client (tests create one per case). */
export function resetCyberEcoForTests(): void {
  instance = null;
}
