/**
 * Invitation codes (F10b, spec F10 §3.2, §4.1; ADR 0032).
 *
 * A code is 80 random bits written as 16 Crockford base32 characters, shown in four groups of four
 * (`XXXX-XXXX-XXXX-XXXX`). Crockford drops I, L, O and U so a code read aloud or copied by eye cannot
 * be confused; a typed O, I or L still lands on the digit it looks like.
 *
 * The database stores only `sha256(normalised code)` as hex (`public.invite_code_hash`), so
 * `normalizeInviteCode` and `hashInviteCode` MUST stay byte-for-byte equal to the SQL: upper case, no
 * spaces or dashes, O to 0, I and L to 1. `src/tests/rls/invite-client-parity.test.ts` runs a code made
 * here through the real `preview_app_invite`.
 */

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_CHARS = 16;
const NOT_CODE_CHAR = /[^0-9A-HJKMNP-TV-Z]/g;

/** Mirrors `public.normalize_invite_code`. */
export function normalizeInviteCode(raw: string): string {
  return raw.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
}

/**
 * What the typed or pasted text can still become: normalised, anything that is not a code character
 * dropped (punctuation from a pasted sentence, a U), at most 16 characters.
 */
export function sanitizeInviteInput(raw: string): string {
  return normalizeInviteCode(raw).replace(NOT_CODE_CHAR, '').slice(0, CODE_CHARS);
}

/** The field's value: the sanitised characters in groups of four, joined with dashes as you type. */
export function formatInviteCode(raw: string): string {
  return sanitizeInviteInput(raw).replace(/(.{4})(?=.)/g, '$1-');
}

export function isCompleteInviteCode(raw: string): boolean {
  return (
    sanitizeInviteInput(raw).length === CODE_CHARS && normalizeInviteCode(raw).length === CODE_CHARS
  );
}

/** `K7QM-…-TW4P`: enough to recognise an invitation without showing the whole secret again. */
export function shortInviteCode(code: string): string {
  const groups = formatInviteCode(code).split('-');
  if (groups.length < 4) return formatInviteCode(code);
  return `${groups[0]}-…-${groups[3]}`;
}

/** sha256 of the normalised code, lower-case hex: what `app_invites.code_hash` holds. */
export async function hashInviteCode(raw: string): Promise<string> {
  const bytes = new TextEncoder().encode(normalizeInviteCode(raw));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 80 random bits from the platform CSPRNG as `XXXX-XXXX-XXXX-XXXX`. */
export function newInviteCode(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(10));
  let bits = '';
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0');
  let code = '';
  for (let i = 0; i < 80; i += 5) code += CROCKFORD[parseInt(bits.slice(i, i + 5), 2)];
  return code.replace(/(.{4})(?=.)/g, '$1-');
}

/**
 * The code in an `#invite=CODE` fragment, formatted; null when there is none. A truncated or odd
 * value is kept as typed so the preview can say it is not valid instead of the page pretending there
 * was no link.
 */
export function extractInviteFromHash(hash: string): string | null {
  const params = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  const value = params.get('invite')?.trim().slice(0, 64);
  if (!value) return null;
  const formatted = formatInviteCode(value);
  return formatted || null;
}

/**
 * A locked invitation only exposes `r***@gmail.com`. This checks the first letter and the domain, so a
 * wrong address is caught before the sign-up call; the database still decides (the hook compares the
 * full address).
 */
export function maskedEmailMatches(email: string, masked: string): boolean {
  const [local = '', domain = ''] = email.trim().toLowerCase().split('@');
  const [maskedLocal = '', maskedDomain = ''] = masked.trim().toLowerCase().split('@');
  if (!local || !domain || !maskedLocal || !maskedDomain) return false;
  return local.startsWith(maskedLocal.charAt(0)) && domain === maskedDomain;
}

/** The message the Share sheet pre-fills (spec F10 §3.3). */
export function inviteShareText(link: string): string {
  return `I'm using JustSplit to split costs. Here's an invitation: ${link}`;
}
