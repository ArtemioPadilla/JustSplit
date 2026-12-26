import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CYBERECO_CALLBACK_PATH,
  cyberEcoAppFor,
  getCyberEco,
  resetCyberEcoForTests,
  resolveCyberEcoConnect,
  resolveCyberEcoHubUrl,
} from './cybereco';

describe('cybereco (ADR 0033)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetCyberEcoForTests();
  });

  it('is on only for the exact string "true"', () => {
    expect(resolveCyberEcoConnect('true')).toBe(true);
    for (const v of [undefined, '', 'TRUE', '1', 'yes'])
      expect(resolveCyberEcoConnect(v)).toBe(false);
  });

  it('talks to https://cybere.co unless the build names another hub', () => {
    expect(resolveCyberEcoHubUrl(undefined)).toBe('https://cybere.co');
    expect(resolveCyberEcoHubUrl('')).toBe('https://cybere.co');
    expect(resolveCyberEcoHubUrl('http://localhost:4400')).toBe('http://localhost:4400');
  });

  it('uses the development client on loopback and the production app elsewhere', () => {
    expect(cyberEcoAppFor('http://localhost:4321')).toBe('justsplit-dev');
    expect(cyberEcoAppFor('http://127.0.0.1:4321')).toBe('justsplit-dev');
    expect(cyberEcoAppFor('https://split.cybere.co')).toBe('justsplit');
    expect(cyberEcoAppFor('https://preview-1.justsplit.pages.dev')).toBe('justsplit');
    expect(cyberEcoAppFor('nonsense')).toBe('justsplit');
  });

  it('returns to the path registered in the hub, apart from the Supabase callback', () => {
    expect(CYBERECO_CALLBACK_PATH).toBe('/auth/cybereco/');
  });

  it('refuses to create a client when the build leaves it off', async () => {
    vi.stubEnv('PUBLIC_CYBERECO_CONNECT', '');
    await expect(getCyberEco()).rejects.toThrow(/not enabled/);
  });
});
