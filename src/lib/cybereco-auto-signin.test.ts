// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearSignedOut,
  markAutoSignInAttempt,
  markSignedOut,
  shouldAutoSignIn,
} from './cybereco-auto-signin';

beforeEach(() => sessionStorage.clear());

describe('automatic CyberEco sign-in', () => {
  it('may run on a fresh visit', () => {
    expect(shouldAutoSignIn()).toBe(true);
  });

  it('waits for a click right after signing out, until the person signs in again', () => {
    markSignedOut();
    expect(shouldAutoSignIn()).toBe(false);
    clearSignedOut();
    expect(shouldAutoSignIn()).toBe(true);
  });

  it('runs at most once a minute, so a failure never loops', () => {
    markAutoSignInAttempt(1_000_000);
    expect(shouldAutoSignIn(1_000_000 + 59_000)).toBe(false);
    expect(shouldAutoSignIn(1_000_000 + 61_000)).toBe(true);
  });
});
