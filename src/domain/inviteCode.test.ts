import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  extractInviteFromHash,
  formatInviteCode,
  hashInviteCode,
  inviteShareText,
  isCompleteInviteCode,
  maskedEmailMatches,
  newInviteCode,
  normalizeInviteCode,
  sanitizeInviteInput,
  shortInviteCode,
} from './inviteCode';

/**
 * F10b (spec F10 §3.2, §4.1): the invitation code. Normalisation and the hash must match
 * `public.normalize_invite_code` / `invite_code_hash` (migration 20260928000019) byte for byte,
 * or a link the app generates would never preview or redeem.
 *
 * Behavior contracts:
 *  - spaces, dashes and lower case are normalised away; O maps to 0, I and L to 1;
 *  - the hash is sha256 hex of the normalised code, whatever way it was typed;
 *  - a generated code is 16 Crockford characters in four groups of four;
 *  - the typed value is formatted in groups of four while typing and pasting.
 */
describe('normalizeInviteCode (parity with the SQL)', () => {
  it('upper-cases, drops spaces and dashes, maps O->0 and I,L->1', () => {
    expect(normalizeInviteCode('k7qm-2xra-9fjd-tw4p')).toBe('K7QM2XRA9FJDTW4P');
    expect(normalizeInviteCode('  K7QM 2XRA\t9FJD-TW4P\n')).toBe('K7QM2XRA9FJDTW4P');
    expect(normalizeInviteCode('OIL0-1l1o')).toBe('01101110');
  });
  it('is empty for empty input', () => {
    expect(normalizeInviteCode('')).toBe('');
  });
});

describe('hashInviteCode', () => {
  it('is the sha256 hex of the normalised code (known vector)', async () => {
    expect(await hashInviteCode('K7QM-2XRA-9FJD-TW4P')).toBe(
      '8c78c0a0d3acaa996edf5eaee4afdb78d3a953e5635ae09260777404a297db5e',
    );
  });
  it('agrees with node:crypto for every way of typing the same code', async () => {
    const expected = createHash('sha256').update('K7QM2XRA9FJDTW4P').digest('hex');
    for (const typed of ['k7qm-2xra-9fjd-tw4p', 'K7QM 2XRA 9FJD TW4P', ' k7qm2xra9fjdtw4p ']) {
      expect(await hashInviteCode(typed)).toBe(expected);
    }
  });
  it('hashes look-alike characters like the SQL does (O is 0)', async () => {
    expect(await hashInviteCode('OIL')).toBe(await hashInviteCode('011'));
  });
});

describe('newInviteCode', () => {
  it('is 16 Crockford base32 characters as XXXX-XXXX-XXXX-XXXX', () => {
    for (let i = 0; i < 50; i += 1) {
      expect(newInviteCode()).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
    }
  });
  it('is random (80 bits): no repeats in a thousand codes', () => {
    const seen = new Set(Array.from({ length: 1000 }, () => newInviteCode()));
    expect(seen.size).toBe(1000);
  });
  it('survives its own normalisation unchanged', () => {
    const code = newInviteCode();
    expect(normalizeInviteCode(code)).toBe(code.replaceAll('-', ''));
  });
});

describe('typing and pasting', () => {
  it('sanitizeInviteInput keeps only code characters, normalised, at most 16', () => {
    expect(sanitizeInviteInput('k7qm-2xra 9fjd.tw4p!!extra')).toBe('K7QM2XRA9FJDTW4P');
    // U is not in the alphabet: dropped. O, I, L map to look-alike digits.
    expect(sanitizeInviteInput('ouil')).toBe('011');
  });
  it('formatInviteCode groups by four while typing', () => {
    expect(formatInviteCode('k7')).toBe('K7');
    expect(formatInviteCode('k7qm')).toBe('K7QM');
    expect(formatInviteCode('k7qm2')).toBe('K7QM-2');
    expect(formatInviteCode('k7qm2xra9fjdtw4p')).toBe('K7QM-2XRA-9FJD-TW4P');
    expect(formatInviteCode('')).toBe('');
  });
  it('a pasted formatted code stays the same', () => {
    expect(formatInviteCode('K7QM-2XRA-9FJD-TW4P')).toBe('K7QM-2XRA-9FJD-TW4P');
  });
  it('isCompleteInviteCode needs all 16 characters', () => {
    expect(isCompleteInviteCode('K7QM-2XRA-9FJD-TW4P')).toBe(true);
    expect(isCompleteInviteCode('k7qm2xra9fjdtw4p')).toBe(true);
    expect(isCompleteInviteCode('K7QM-2XRA-9FJD')).toBe(false);
    expect(isCompleteInviteCode('')).toBe(false);
  });
  it('shortInviteCode hides the middle of a code', () => {
    expect(shortInviteCode('K7QM-2XRA-9FJD-TW4P')).toBe('K7QM-…-TW4P');
  });
});

describe('extractInviteFromHash (the #invite=CODE fragment)', () => {
  it('reads the code and formats it', () => {
    expect(extractInviteFromHash('#invite=K7QM-2XRA-9FJD-TW4P')).toBe('K7QM-2XRA-9FJD-TW4P');
    expect(extractInviteFromHash('#invite=k7qm2xra9fjdtw4p')).toBe('K7QM-2XRA-9FJD-TW4P');
  });
  it('is null when there is no code', () => {
    expect(extractInviteFromHash('')).toBeNull();
    expect(extractInviteFromHash('#')).toBeNull();
    expect(extractInviteFromHash('#other=1')).toBeNull();
    expect(extractInviteFromHash('#invite=')).toBeNull();
  });
  it('keeps a truncated code so the preview can say it is not valid', () => {
    expect(extractInviteFromHash('#invite=K7QM-2XRA')).toBe('K7QM-2XRA');
  });
});

describe('maskedEmailMatches (a locked invitation, e.g. r***@gmail.com)', () => {
  it('matches the first letter and the domain, case-insensitively', () => {
    expect(maskedEmailMatches('rosa@gmail.com', 'r***@gmail.com')).toBe(true);
    expect(maskedEmailMatches(' Rosa@Gmail.com ', 'r***@gmail.com')).toBe(true);
  });
  it('rejects another letter or domain', () => {
    expect(maskedEmailMatches('ana@gmail.com', 'r***@gmail.com')).toBe(false);
    expect(maskedEmailMatches('rosa@outlook.com', 'r***@gmail.com')).toBe(false);
    expect(maskedEmailMatches('', 'r***@gmail.com')).toBe(false);
  });
});

describe('inviteShareText', () => {
  it('is the spec message with the link', () => {
    expect(inviteShareText('https://split.cybere.co/auth/signup/#invite=K7QM')).toBe(
      "I'm using JustSplit to split costs. Here's an invitation: https://split.cybere.co/auth/signup/#invite=K7QM",
    );
  });
});
