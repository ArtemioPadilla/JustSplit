/**
 * Group links on the CyberEco hub (ADR 0034). A hub invite token is case-sensitive base64url and does not fit
 * JustSplit's `XXXX-XXXX-XXXX-XXXX` invite codes, so it travels in its own fragment, `#hub=TOKEN~EXPIRES`, where
 * EXPIRES is the hub's expiry in epoch milliseconds (so the page can say until when it is valid without asking).
 * Inside the app the pair is one string with a `hub:` prefix, which is how the invite repo tells it apart.
 */
const TOKEN = /^[A-Za-z0-9_-]{16,256}$/;

export const HUB_INVITE_PREFIX = 'hub:';

export function isHubInviteCode(code: string): boolean {
  return code.startsWith(HUB_INVITE_PREFIX);
}

export function hubInviteCode(token: string, expiresAt: string): string {
  return `${HUB_INVITE_PREFIX}${token}~${Date.parse(expiresAt)}`;
}

/** The token and expiry of a `hub:` code; null when it is not one or is malformed. */
export function parseHubInviteCode(
  code: string,
): { token: string; expiresAt: string | null } | null {
  if (!isHubInviteCode(code)) return null;
  const [token = '', ms = ''] = code.slice(HUB_INVITE_PREFIX.length).split('~');
  if (!TOKEN.test(token)) return null;
  const n = Number(ms);
  return { token, expiresAt: Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : null };
}

/** The `hub:` code in a `#hub=…` fragment; null when there is none. */
export function extractHubInviteFromHash(hash: string): string | null {
  const value = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash).get('hub')?.trim();
  if (!value) return null;
  const code = `${HUB_INVITE_PREFIX}${value.slice(0, 300)}`;
  return parseHubInviteCode(code) ? code : null;
}

/** The fragment that carries a `hub:` code. */
export function hubInviteFragment(code: string): string {
  return `#hub=${code.slice(HUB_INVITE_PREFIX.length)}`;
}
