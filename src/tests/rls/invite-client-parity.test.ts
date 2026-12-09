// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { hashInviteCode as clientHash, newInviteCode as clientNewCode } from '@/domain/inviteCode';
import { anon, hashInviteCode as sqlReferenceHash, makeInvite } from './fixtures';

/**
 * F10b (spec F10 §4.1, ADR 0032): the code the BROWSER generates and hashes (`src/domain/inviteCode.ts`,
 * Web Crypto) must be found by the DATABASE (`invite_code_hash` in `preview_app_invite`). This runs one
 * client-made code through the real function, in the ways a person types or pastes it.
 */
describe('client code generation and hashing agree with the SQL', () => {
  it('a code made and hashed by the client previews as ok, however it is typed', async () => {
    const code = clientNewCode();
    // Owner invitation (service role) carrying the CLIENT's hash, as `repos/invites.create` would insert it.
    await makeInvite(null, { code_hash: await clientHash(code) });

    for (const typed of [
      code,
      code.toLowerCase(),
      code.replaceAll('-', ' '),
      code.replaceAll('-', ''),
    ]) {
      const { data, error } = await anon().rpc('preview_app_invite', { p_code: typed });
      expect(error, typed).toBeNull();
      expect(data.status, typed).toBe('ok');
    }
  });

  it('the client hash is the same string as the test fixtures own reference hash', async () => {
    const code = clientNewCode();
    expect(await clientHash(code)).toBe(sqlReferenceHash(code));
  });

  it('a different code does not preview as ok', async () => {
    const { data } = await anon().rpc('preview_app_invite', { p_code: clientNewCode() });
    expect(data.status).toBe('invalid');
  });
});
