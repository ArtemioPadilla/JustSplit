import { z } from 'zod';

/**
 * Invitation shapes that cross the network or storage boundary (F10b, ADR 0032; CLAUDE.md: cross-boundary
 * types are Zod schemas, never interfaces). `app_invites` is not a SchemaMap collection (own-row access
 * through `repos/invites.ts`), so these are the only definition of its rows.
 */

const IsoDate = z.string().min(1);

/** A row of `app_invites` as PostgREST returns it (snake_case). `code_hash` is never selected. */
const AppInviteRowSchema = z.object({
  id: z.string(),
  label: z.string().nullable(),
  locked_email: z.string().nullable(),
  expires_at: IsoDate,
  max_uses: z.number(),
  uses: z.number(),
  revoked_at: IsoDate.nullable(),
  created_at: IsoDate,
  /** F2a: set on a group link, null on a plain invitation (older responses omit both). */
  group_id: z.string().nullable().default(null),
  group_name: z.string().nullable().default(null),
  /**
   * Who made it. Read from the table (F2c), where any admin of the group sees every link of it; `my_invites()`
   * only returns the caller's own rows and omits it.
   */
  created_by: z.string().nullable().default(null),
  /**
   * `my_invites()` only (F10b): the redeemers who claimed AND are still the caller's accepted friends. An insert's
   * returned row has no such column, hence the default. Never an e-mail.
   */
  joined: z.array(z.object({ user_id: z.string(), name: z.string() })).default([]),
});

/** Columns an insert asks back (no `code_hash`, no `created_by`: it is always the caller). */
export const APP_INVITE_COLUMNS =
  'id,label,locked_email,expires_at,max_uses,uses,revoked_at,created_at,group_id,created_by';

export const AppInviteSchema = AppInviteRowSchema.transform((row) => ({
  id: row.id,
  label: row.label,
  lockedEmail: row.locked_email,
  expiresAt: row.expires_at,
  maxUses: row.max_uses,
  uses: row.uses,
  revokedAt: row.revoked_at,
  createdAt: row.created_at,
  groupId: row.group_id,
  groupName: row.group_name,
  createdBy: row.created_by,
  joined: row.joined.map((who) => ({ userId: who.user_id, name: who.name })),
}));
export type AppInvite = z.output<typeof AppInviteSchema>;

/** `my_invite_quota()`: the server's limit, what counts against it, and what is left (never below 0). */
export const InviteQuotaSchema = z.object({
  quota: z.number(),
  live: z.number(),
  left: z.number(),
});
export type InviteQuota = z.infer<typeof InviteQuotaSchema>;

/** What `preview_app_invite` returns. Unknown, wrong, empty and rate-limited codes are all a bare `invalid`. */
const PreviewWire = z.union([
  z.object({ status: z.literal('invalid') }),
  z.object({
    status: z.enum(['ok', 'expired', 'used_up', 'revoked']),
    inviter_name: z.string(),
    locked: z.boolean(),
    masked_email: z.string().nullable(),
    expires_at: IsoDate,
    // F2a: absent in older responses, which are plain invitations.
    kind: z.enum(['app', 'group']).default('app'),
    group_name: z.string().nullable().default(null),
    member_count: z.number().nullable().default(null),
  }),
]);

interface InvitePreviewDetails {
  inviterName: string;
  locked: boolean;
  /** `r***@gmail.com` when the invitation is locked to one address. */
  maskedEmail: string | null;
  expiresAt: string;
  /** `group`: a link to join one group (no friendship); `app`: an invitation to JustSplit. */
  kind: 'app' | 'group';
  groupName: string | null;
  memberCount: number | null;
}
/** An invitation that can be used. */
export type OkInvitePreview = InvitePreviewDetails & { status: 'ok' };
export type InvitePreview =
  | { status: 'invalid' }
  | OkInvitePreview
  | (InvitePreviewDetails & { status: 'expired' | 'used_up' | 'revoked' });
export type InvitePreviewStatus = InvitePreview['status'];

export const InvitePreviewSchema = PreviewWire.transform((wire): InvitePreview => {
  if (wire.status === 'invalid') return { status: 'invalid' };
  return {
    status: wire.status,
    inviterName: wire.inviter_name,
    locked: wire.locked,
    maskedEmail: wire.masked_email,
    expiresAt: wire.expires_at,
    kind: wire.kind,
    groupName: wire.group_name,
    memberCount: wire.member_count,
  };
});

/** What `claim_app_invite` returns when there is something to claim (`null` otherwise). */
export const InviteClaimSchema = z
  .object({
    inviter_id: z.string().nullable(),
    inviter_name: z.string().nullable(),
    friended: z.boolean(),
    // F2a: present only when the claim joined a group.
    group_id: z.string().nullish(),
    group_name: z.string().nullish(),
  })
  .transform((wire) => ({
    inviterId: wire.inviter_id,
    inviterName: wire.inviter_name,
    friended: wire.friended,
    ...(wire.group_id ? { groupId: wire.group_id, groupName: wire.group_name ?? null } : {}),
  }));
export type InviteClaim = z.output<typeof InviteClaimSchema>;

/** The per-user, per-device memory behind the one-time first-join card (`localStorage`, ADR 0019). */
export const FirstJoinStateSchema = z.object({
  inviterId: z.string(),
  inviterName: z.string(),
  dismissed: z.boolean(),
  /** F2b: set when the claim joined a group instead of befriending the inviter. */
  groupId: z.string().optional(),
  groupName: z.string().nullable().optional(),
});
export type FirstJoinState = z.infer<typeof FirstJoinStateSchema>;

/** What `join_group_with_invite` returns: the outcome, and the group when the caller is now in it. */
export const GroupJoinResultSchema = z
  .discriminatedUnion('status', [
    z.object({
      status: z.enum(['joined', 'already_member']),
      group_id: z.string(),
      group_name: z.string(),
    }),
    z.object({
      status: z.enum(['expired', 'revoked', 'used_up', 'group_full', 'invalid', 'rate_limited']),
    }),
  ])
  .transform((wire) =>
    'group_id' in wire
      ? { status: wire.status, groupId: wire.group_id, groupName: wire.group_name }
      : { status: wire.status },
  );
export type GroupJoinResult = z.output<typeof GroupJoinResultSchema>;
export type GroupJoinStatus = GroupJoinResult['status'];
