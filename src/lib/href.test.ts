import { describe, expect, it } from 'vitest';
import { safeNext, signInHrefFor } from './href';

/**
 * `safeNext` guards the auth `?next=` redirect target (plan B4). With
 * `ASTRO_BASE` unset, `withBase('//evil.example')` is a protocol-relative
 * URL — an open redirect the subpath deploy would otherwise mask — so this
 * only ever returns `/` or a same-origin path whose first segment is a known
 * route family.
 */
describe('safeNext (plan B4, spec D2)', () => {
  it('falls back to / for a protocol-relative URL (open redirect)', () => {
    expect(safeNext('//evil.example')).toBe('/');
  });

  it('falls back to / for an absolute URL', () => {
    expect(safeNext('https://evil.example')).toBe('/');
  });

  it('falls back to / for a backslash-prefixed path (browser-normalized redirect trick)', () => {
    expect(safeNext('/\\evil.example')).toBe('/');
  });

  it('falls back to / for a path outside the known route families', () => {
    expect(safeNext('/unknown/x')).toBe('/');
  });

  it('falls back to / for null/undefined/empty', () => {
    expect(safeNext(null)).toBe('/');
    expect(safeNext(undefined)).toBe('/');
    expect(safeNext('')).toBe('/');
  });

  it('returns a known route-family path with a query string unchanged', () => {
    expect(safeNext('/expenses/abc-1?event=x')).toBe('/expenses/abc-1?event=x');
  });

  it('allows the group-link page, so sign-in and sign-up can hand back to it (F2b)', () => {
    expect(safeNext('/join/')).toBe('/join/');
  });

  it.each(['expenses', 'events', 'groups', 'friends', 'settlements', 'profile'])(
    'allows the %s route family',
    (family) => {
      expect(safeNext(`/${family}/123`)).toBe(`/${family}/123`);
    },
  );
});

describe('signInHrefFor (plan B21b: a deep link survives the sign-in redirect)', () => {
  it('carries a validated destination through ?next=', () => {
    expect(signInHrefFor('/groups/seed-group-casa/', '')).toBe(
      '/auth/signin/?next=%2Fgroups%2Fseed-group-casa%2F',
    );
    expect(signInHrefFor('/expenses/new/', '?group=g1')).toBe(
      '/auth/signin/?next=%2Fexpenses%2Fnew%2F%3Fgroup%3Dg1',
    );
  });

  it('drops a destination safeNext would reject, and the bare root', () => {
    expect(signInHrefFor('/', '')).toBe('/auth/signin/');
    expect(signInHrefFor('/admin/', '')).toBe('/auth/signin/');
    expect(signInHrefFor('/groups/a b/', '')).toBe('/auth/signin/');
  });
});
