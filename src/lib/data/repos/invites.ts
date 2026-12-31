import { hubInviteCode, hubInviteFragment, parseHubInviteCode } from '@/domain/hubInvite';
import { hashInviteCode, newInviteCode } from '@/domain/inviteCode';
import { $profile } from '@/stores/auth';
import { newRowId } from '@/lib/new-id';
import { withBase } from '@/lib/href';
import {
  APP_INVITE_COLUMNS,
  AppInviteSchema,
  GroupJoinResultSchema,
  InviteClaimSchema,
  InviteQuotaSchema,
  InvitePreviewSchema,
  type AppInvite,
  type GroupJoinResult,
  type InviteClaim,
  type InviteQuota,
  type InvitePreview,
} from '@/schemas/invite';
import { requireSupabase } from '../client';
import { assertOnline, requireUid } from '../require-adapter';
import { dataBackend, storageAdapter } from '../adapter';
import type { LazyHubAdapter } from '../hub/lazy-hub-adapter';

/** The hub adapter, when this build keeps groups on the CyberEco hub (ADR 0034). */
function hub(): LazyHubAdapter | null {
  return dataBackend === 'hub' ? (storageAdapter as unknown as LazyHubAdapter) : null;
}

const ANONYMOUS_INVITER = 'A JustSplit member';

/**
 * `invites` repo (F10b, spec F10 §3, §4; ADR 0032). `app_invites` is own-row and NOT a SchemaMap collection
 * (it holds a hash and a quota, not a shareable document), so, like `profiles.ts`, this file never spells a
 * StorageAdapter collection literal (`src/tests/collections-mapped.test.ts`). It reaches the table and the
 * two invitation functions through the one Supabase client in `../client`, inside the data-layer boundary
 * (CLAUDE.md rule 7); islands and stores never import the SDK.
 *
 * The sign-up gate is the database's (the Before User Created hook); nothing here decides who may join.
 * RLS decides who may read or change a row. This file shapes the calls and parses what comes back.
 */

/** The server's `invite_quota_exceeded` (SQLSTATE P0403), as a type the page can show its own sentence for. */
export class InviteQuotaError extends Error {
  constructor() {
    super('You have used all your invitations.');
    this.name = 'InviteQuotaError';
  }
}

function isQuotaError(error: { message?: string; code?: string }): boolean {
  return error.message === 'invite_quota_exceeded' || error.code === 'P0403';
}

export interface CreateInviteInput {
  /** "Who is it for?": seen only by the creator. */
  label?: string;
  /** Lock the invitation to one address. The hook compares it lower-cased with the sign-up e-mail. */
  lockedEmail?: string;
}

export interface CreatedInvite {
  invite: AppInvite;
  /** The code, shown once: only its hash is stored. */
  code: string;
  /** The full link to hand out, `<origin>/auth/signup/#invite=CODE`. */
  link: string;
}

/** The sign-up link for a code. The fragment is never sent to a server. */
export function inviteLink(code: string): string {
  return `${new URL(withBase('/auth/signup/'), window.location.origin).href}#invite=${code}`;
}

/** The join-page link for a code (group links, F2): same `#invite=` fragment, so the stash keeps working. */
export function joinLink(code: string): string {
  const base = new URL(withBase('/join/'), window.location.origin).href;
  return parseHubInviteCode(code) ? `${base}${hubInviteFragment(code)}` : `${base}#invite=${code}`;
}

/**
 * Creates an invitation. The code is generated here from the platform CSPRNG and hashed with Web Crypto; the
 * insert carries only the hash, so a lost link means turning that invitation off and making another. `uses`,
 * `max_uses`, `revoked_at` and `expires_at` are left to the server defaults and its insert check.
 */
export async function create(input: CreateInviteInput = {}): Promise<CreatedInvite> {
  assertOnline(); // ADR 0015: writes require a connection
  const uid = requireUid();
  const code = newInviteCode();
  const label = input.label?.trim();
  const lockedEmail = input.lockedEmail?.trim().toLowerCase();
  const row = {
    id: newRowId(),
    code_hash: await hashInviteCode(code),
    created_by: uid,
    ...(label ? { label } : {}),
    ...(lockedEmail ? { locked_email: lockedEmail } : {}),
  };
  const { data, error } = await requireSupabase()
    .from('app_invites')
    .insert(row)
    .select(APP_INVITE_COLUMNS)
    .single();
  if (error) throw isQuotaError(error) ? new InviteQuotaError() : error;
  return { invite: AppInviteSchema.parse(data), code, link: inviteLink(code) };
}

/** Turns one unused invitation off. Only `revoked_at` is sent: the guard trigger allows nothing else, and stamps the time itself. */
export async function revoke(id: string): Promise<void> {
  assertOnline(); // ADR 0015: writes require a connection
  const { error } = await requireSupabase()
    .from('app_invites')
    .update({ revoked_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw error;
}

/**
 * The caller's own invitations, newest first, through `my_invites()`: the table's columns plus who joined
 * (claimed and still friends, never an e-mail). The redemptions table stays closed to every client.
 */
export async function list(): Promise<AppInvite[]> {
  const { data, error } = await requireSupabase().rpc('my_invites');
  if (error) throw error;
  return (data ?? []).map((row: unknown) => AppInviteSchema.parse(row));
}

/** The server's quota figures for the caller (`my_invite_quota()`): same definition of "live" as the insert trigger. */
export async function quota(): Promise<InviteQuota> {
  const { data, error } = await requireSupabase().rpc('my_invite_quota');
  if (error) throw error;
  return InviteQuotaSchema.parse(data);
}

/**
 * What the sign-up page shows for a code (anon-callable). The function normalises the code itself, so it is
 * sent as typed. A network or database error is thrown, never turned into "invalid": the page says it could
 * not check.
 */
export async function preview(code: string): Promise<InvitePreview> {
  const hubCode = parseHubInviteCode(code);
  if (hubCode) {
    // A hub invite cannot be looked at without using it: the page shows what the link itself says.
    const expiresAt = hubCode.expiresAt ?? new Date().toISOString();
    const details = {
      inviterName: ANONYMOUS_INVITER,
      locked: false,
      maskedEmail: null,
      expiresAt,
      kind: 'group' as const,
      groupName: null,
      memberCount: null,
    };
    return Date.parse(expiresAt) <= Date.now()
      ? { status: 'expired', ...details }
      : { status: 'ok', ...details };
  }
  const { data, error } = await requireSupabase().rpc('preview_app_invite', { p_code: code });
  if (error) throw error;
  return InvitePreviewSchema.parse(data);
}

/**
 * Claims the caller's invitation after their first confirmed session: sets the redemption's user and creates
 * the accepted friendship with the inviter (idempotent on the server). `null` when there is nothing to claim.
 * It writes a friendship, so it refuses offline like every writer.
 */
export async function claim(): Promise<InviteClaim | null> {
  assertOnline(); // ADR 0015: it creates the friendship
  const { data, error } = await requireSupabase().rpc('claim_app_invite');
  if (error) throw error;
  return data === null || data === undefined ? null : InviteClaimSchema.parse(data);
}

export interface CreateGroupLinkInput {
  expiresInDays: 1 | 7 | 30;
  maxUses: 1 | 10 | 50;
  /** Seen only by the group's admins. */
  label?: string;
}

/**
 * Creates a group link (F2, spec §3.2): an `app_invites` row with `group_id`, made by a group admin (RLS).
 * Same device-side code as `create`; the link is `/join/#invite=CODE` and is shown once. The expiry is
 * computed here but the server caps it at now + 30 days, so a minute is shaved off: a client clock a few
 * seconds ahead must not turn "30 days" into a rejected insert.
 */
export async function createGroupLink(
  groupId: string,
  input: CreateGroupLinkInput,
): Promise<CreatedInvite> {
  assertOnline(); // ADR 0015: writes require a connection
  const uid = requireUid();
  const label = input.label?.trim();
  const onHub = hub();
  if (onHub) {
    // The hub's invites are single-use and last 7 days at most (ADR 0034).
    const created = await onHub.createInvite(groupId, input.expiresInDays);
    const code = hubInviteCode(created.token, created.expiresAt);
    const invite: AppInvite = {
      id: created.inviteId,
      label: label ?? null,
      lockedEmail: null,
      expiresAt: created.expiresAt,
      maxUses: 1,
      uses: 0,
      revokedAt: null,
      createdAt: new Date().toISOString(),
      groupId,
      groupName: null,
      createdBy: uid,
      joined: [],
    };
    return { invite, code, link: joinLink(code) };
  }
  const code = newInviteCode();
  const row = {
    id: newRowId(),
    code_hash: await hashInviteCode(code),
    created_by: uid,
    group_id: groupId,
    max_uses: input.maxUses,
    expires_at: new Date(Date.now() + input.expiresInDays * 86_400_000 - 60_000).toISOString(),
    ...(label ? { label } : {}),
  };
  const { data, error } = await requireSupabase()
    .from('app_invites')
    .insert(row)
    .select(APP_INVITE_COLUMNS)
    .single();
  if (error) throw isQuotaError(error) ? new InviteQuotaError() : error;
  return { invite: AppInviteSchema.parse(data), code, link: joinLink(code) };
}

/**
 * Joins the group a link is for (authenticated). The server decides everything (rate limit, expiry,
 * capacity); the outcome comes back as a status for the page to put in a sentence. It adds a member, so it
 * refuses offline.
 */
export async function joinGroup(code: string): Promise<GroupJoinResult> {
  assertOnline(); // ADR 0015: it adds a member
  const hubCode = parseHubInviteCode(code);
  if (hubCode) {
    const onHub = hub();
    if (!onHub) return { status: 'invalid' };
    const joined = await onHub.joinWithToken(hubCode.token, $profile.get()?.name ?? '');
    return joined
      ? { status: 'joined', groupId: joined.groupId, groupName: joined.groupName }
      : { status: 'invalid' };
  }
  const { data, error } = await requireSupabase().rpc('join_group_with_invite', { p_code: code });
  if (error) throw error;
  return GroupJoinResultSchema.parse(data);
}

/** The group links of one group, newest first (RLS: only the group's admins see any). For the admin dialog (F2c). */
export async function listGroupLinks(groupId: string): Promise<AppInvite[]> {
  // The hub does not list a group's invites; a hub link is shown once, when it is made.
  if (hub()) return [];
  const { data, error } = await requireSupabase()
    .from('app_invites')
    .select(APP_INVITE_COLUMNS)
    .eq('group_id', groupId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return (data ?? []).map((row: unknown) => AppInviteSchema.parse(row));
}
