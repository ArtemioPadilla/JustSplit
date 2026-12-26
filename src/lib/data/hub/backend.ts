import type { GroupConsent } from '@cyber-eco/sdk/groups';

/**
 * Which backend holds JustSplit's groups, expenses, settlements and events
 * (ADR 0034). `supabase` (the default) is JustSplit's own database; `hub` is
 * CyberEco Hub groups through `@cyber-eco/sdk/groups`.
 */
export type DataBackend = 'supabase' | 'hub';

export function resolveDataBackend(value: string | undefined): DataBackend {
  return value?.trim() === 'hub' ? 'hub' : 'supabase';
}

/**
 * The groups notice a member accepts when creating or joining a group, from
 * `PUBLIC_CYBERECO_GROUPS_NOTICE_VERSION` and `PUBLIC_CYBERECO_GROUPS_NOTICE_SHA256`.
 * `null` until the notice exists: the Hub then refuses to create or join a
 * group, which is right, because nobody has been shown one.
 */
export function resolveGroupsConsent(
  version: string | undefined,
  sha256: string | undefined,
): GroupConsent | null {
  const v = version?.trim() ?? '';
  const h = sha256?.trim().toLowerCase() ?? '';
  if (!v || v.length > 64 || !/^[0-9a-f]{64}$/.test(h)) return null;
  return { noticeVersion: v, noticeSha256: h };
}
