import { describe, expect, it } from 'vitest';
import {
  APP_INVITE_COLUMNS,
  AppInviteSchema,
  FirstJoinStateSchema,
  GroupJoinResultSchema,
  InviteClaimSchema,
  InvitePreviewSchema,
} from './invite';

/**
 * F2b (spec F2 §3.2, §12): the group-link fields cross the network in four shapes. Every one is
 * backward compatible: a response or a stored state from before F2a still parses.
 */
const OK = {
  status: 'ok',
  inviter_name: 'Ana',
  locked: false,
  masked_email: null,
  expires_at: '2026-12-22T12:00:00+00:00',
};

describe('InvitePreviewSchema', () => {
  it('a response without the F2a keys is an app invitation', () => {
    expect(InvitePreviewSchema.parse(OK)).toMatchObject({
      status: 'ok',
      kind: 'app',
      groupName: null,
      memberCount: null,
    });
  });

  it('a group link carries the group name and size', () => {
    expect(
      InvitePreviewSchema.parse({ ...OK, kind: 'group', group_name: 'Trip', member_count: 4 }),
    ).toMatchObject({ kind: 'group', groupName: 'Trip', memberCount: 4 });
  });
});

describe('InviteClaimSchema', () => {
  it('old results parse with no group', () => {
    const claim = InviteClaimSchema.parse({ inviter_id: 'u', inviter_name: 'Ana', friended: true });
    expect(claim.groupId ?? null).toBeNull();
  });

  it('a group claim names the group', () => {
    expect(
      InviteClaimSchema.parse({
        inviter_id: 'u',
        inviter_name: 'Ana',
        friended: false,
        group_id: 'g1',
        group_name: 'Trip',
      }),
    ).toMatchObject({ friended: false, groupId: 'g1', groupName: 'Trip' });
  });
});

describe('AppInviteSchema', () => {
  const row = {
    id: 'i1',
    label: null,
    locked_email: null,
    expires_at: '2026-12-22T12:00:00+00:00',
    max_uses: 10,
    uses: 0,
    revoked_at: null,
    created_at: '2026-12-08T12:00:00+00:00',
  };

  it('defaults the group to none', () => {
    expect(AppInviteSchema.parse(row)).toMatchObject({ groupId: null, groupName: null });
  });

  it('reads a group link', () => {
    expect(AppInviteSchema.parse({ ...row, group_id: 'g1', group_name: 'Trip' })).toMatchObject({
      groupId: 'g1',
      groupName: 'Trip',
    });
  });
});

describe('AppInviteSchema createdBy (F2c)', () => {
  const row = {
    id: 'i1',
    label: null,
    locked_email: null,
    expires_at: '2026-12-22T12:00:00+00:00',
    max_uses: 10,
    uses: 0,
    revoked_at: null,
    created_at: '2026-12-08T12:00:00+00:00',
  };

  it('reads who made a link, and defaults to nobody for rows that do not say', () => {
    expect(AppInviteSchema.parse({ ...row, created_by: 'u-ana' })).toMatchObject({
      createdBy: 'u-ana',
    });
    expect(AppInviteSchema.parse(row)).toMatchObject({ createdBy: null });
  });

  it('asks the table for the column, so any admin can name the link maker', () => {
    expect(APP_INVITE_COLUMNS.split(',')).toContain('created_by');
  });
});

describe('GroupJoinResultSchema', () => {
  it.each(['joined', 'already_member'] as const)('%s names the group', (status) => {
    expect(GroupJoinResultSchema.parse({ status, group_id: 'g1', group_name: 'Trip' })).toEqual({
      status,
      groupId: 'g1',
      groupName: 'Trip',
    });
  });

  it.each(['expired', 'revoked', 'used_up', 'group_full', 'invalid', 'rate_limited'] as const)(
    '%s is a bare status',
    (status) => {
      expect(GroupJoinResultSchema.parse({ status })).toEqual({ status });
    },
  );

  it('rejects a status it does not know', () => {
    expect(GroupJoinResultSchema.safeParse({ status: 'weird' }).success).toBe(false);
  });
});

describe('FirstJoinStateSchema', () => {
  it('a state stored before F2b still parses', () => {
    expect(
      FirstJoinStateSchema.parse({ inviterId: 'u', inviterName: 'Ana', dismissed: false }),
    ).toMatchObject({ inviterId: 'u' });
  });

  it('keeps the group of a group join', () => {
    expect(
      FirstJoinStateSchema.parse({
        inviterId: 'u',
        inviterName: 'Ana',
        dismissed: false,
        groupId: 'g1',
        groupName: 'Trip',
      }),
    ).toMatchObject({ groupId: 'g1', groupName: 'Trip' });
  });
});
