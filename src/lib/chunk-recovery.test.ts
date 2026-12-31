// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installChunkRecovery, isChunkLoadError, reloadForChunkError } from './chunk-recovery';

/**
 * B21e behaviour contract: a lazy chunk that fails to load (a stale tab after a
 * deploy, or a dropped connection) is recovered by ONE automatic reload; a second
 * failure inside the guard window is left to the UI (no reload loop).
 */
describe('chunk-recovery', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => sessionStorage.clear());

  it('recognises dynamic-import and chunk failures, and nothing else', () => {
    expect(
      isChunkLoadError(
        new TypeError('Failed to fetch dynamically imported module: http://x/_astro/A.js'),
      ),
    ).toBe(true);
    expect(isChunkLoadError(new Error('error loading dynamically imported module'))).toBe(true);
    expect(isChunkLoadError(new Error('Loading chunk 12 failed.'))).toBe(true);
    const named = new Error('x');
    named.name = 'ChunkLoadError';
    expect(isChunkLoadError(named)).toBe(true);
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
    expect(isChunkLoadError('Failed to fetch dynamically imported module')).toBe(false);
  });

  it('reloads once, then refuses inside the guard window, then allows again later', () => {
    const reload = vi.fn();
    expect(reloadForChunkError(reload, 1_000)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reloadForChunkError(reload, 5_000)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reloadForChunkError(reload, 1_000 + 120_000)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('handles vite:preloadError: prevents the throw and reloads once', () => {
    const reload = vi.fn();
    const dispose = installChunkRecovery(window, reload);
    const event = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('vite:preloadError', { cancelable: true }));
    expect(reload).toHaveBeenCalledTimes(1);
    dispose();
    sessionStorage.clear();
    window.dispatchEvent(new Event('vite:preloadError', { cancelable: true }));
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
