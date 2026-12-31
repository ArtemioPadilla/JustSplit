import { describe, expect, it } from 'vitest';
import {
  extractHubInviteFromHash,
  hubInviteCode,
  hubInviteFragment,
  isHubInviteCode,
  parseHubInviteCode,
} from './hubInvite';

const TOKEN = 'Ab-_0123456789abcdefghijklmnopqrstuvwxyzABCDE';

describe('hub invite links', () => {
  it('round-trips a token and its expiry through the link fragment', () => {
    const code = hubInviteCode(TOKEN, '2026-12-31T12:00:00.000Z');
    expect(isHubInviteCode(code)).toBe(true);
    expect(parseHubInviteCode(code)).toEqual({
      token: TOKEN,
      expiresAt: '2026-12-31T12:00:00.000Z',
    });
    expect(extractHubInviteFromHash(hubInviteFragment(code))).toBe(code);
  });
  it('keeps the token exactly as the hub made it (case and symbols)', () => {
    expect(parseHubInviteCode(`hub:${TOKEN}~1`)!.token).toBe(TOKEN);
  });
  it('ignores what is not a hub link', () => {
    expect(extractHubInviteFromHash('#invite=K7QM-AAAA-BBBB-CCCC')).toBeNull();
    expect(extractHubInviteFromHash('#hub=short')).toBeNull();
    expect(extractHubInviteFromHash('#hub=bad token!~1')).toBeNull();
    expect(parseHubInviteCode('K7QM-AAAA-BBBB-CCCC')).toBeNull();
    expect(parseHubInviteCode(`hub:${TOKEN}`)).toEqual({ token: TOKEN, expiresAt: null });
  });
});
