// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { clearAuthLogTraces } from '@/lib/query-cache-key';
import { markReminded, readRemindedOn, reminderKey } from './reminder-cooldown';

/**
 * F1b (spec §3.5): the device-local "You reminded Beto on 26 Nov" note. Behavior contracts:
 *   1. What is stored is a calendar date only, under `justsplit:reminded:<scope>:<uid>`.
 *   2. The note is read back for 7 days, then it is gone (it informs; it never blocks).
 *   3. Storage that throws never throws out of here.
 *   4. Signing out / resetting local data removes it with the rest of the person's local state.
 */
afterEach(() => localStorage.clear());

const MON = new Date(2026, 10, 23, 10, 0, 0); // 23 Nov 2026, local time

describe('reminder cool-down note', () => {
  it('stores the date only, keyed by scope and debtor uid', () => {
    markReminded('event:ev1', 'u2', MON);
    expect(reminderKey('event:ev1', 'u2')).toBe('justsplit:reminded:event:ev1:u2');
    expect(localStorage.getItem('justsplit:reminded:event:ev1:u2')).toBe('2026-11-23');
  });

  it('is readable for 7 days and not after', () => {
    markReminded('personal', 'u2', MON);
    expect(readRemindedOn('personal', 'u2', new Date(2026, 10, 29, 23, 0))).toBe('2026-11-23');
    expect(readRemindedOn('personal', 'u2', new Date(2026, 10, 30, 9, 0))).toBeNull();
  });

  it('is per scope and per person', () => {
    markReminded('personal', 'u2', MON);
    expect(readRemindedOn('personal', 'u3', MON)).toBeNull();
    expect(readRemindedOn('event:ev1', 'u2', MON)).toBeNull();
  });

  it('ignores a malformed stored value', () => {
    localStorage.setItem(reminderKey('personal', 'u2'), 'not a date');
    expect(readRemindedOn('personal', 'u2', MON)).toBeNull();
  });

  it('never throws when storage does', () => {
    const get = Storage.prototype.getItem;
    const set = Storage.prototype.setItem;
    Storage.prototype.getItem = () => {
      throw new Error('denied');
    };
    Storage.prototype.setItem = () => {
      throw new Error('denied');
    };
    try {
      expect(() => markReminded('personal', 'u2', MON)).not.toThrow();
      expect(readRemindedOn('personal', 'u2', MON)).toBeNull();
    } finally {
      Storage.prototype.getItem = get;
      Storage.prototype.setItem = set;
    }
  });

  it('is removed with the rest of a person’s local traces on sign-out / reset', () => {
    markReminded('personal', 'u2', MON);
    clearAuthLogTraces();
    expect(localStorage.getItem(reminderKey('personal', 'u2'))).toBeNull();
  });
});
