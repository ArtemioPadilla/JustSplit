// @vitest-environment jsdom
import { act } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { $online } from '@/stores/online';
import OfflineBanner from './OfflineBanner';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * B21e: loading the app while offline threw React error #418 (and the
 * HydrationCanary then badged the feedback button). The static HTML always has
 * the online (empty) banner, so the first client render must match it and only
 * then switch to the offline pill.
 */
describe('OfflineBanner hydration (B21e, #418)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
    $online.set(true);
  });

  it('hydrates without a mismatch when the page loaded offline, then shows the offline pill', async () => {
    $online.set(true);
    const serverHtml = renderToString(<OfflineBanner />);
    expect(serverHtml).not.toContain('offline');

    // The browser is offline by the time the idle island hydrates.
    $online.set(false);

    const container = document.createElement('div');
    container.innerHTML = serverHtml;
    document.body.appendChild(container);
    const recoverable: unknown[] = [];
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    let root: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => {
      root = hydrateRoot(container, <OfflineBanner />, {
        onRecoverableError: (e) => recoverable.push(e),
      });
    });

    expect(recoverable).toEqual([]);
    expect(consoleError.mock.calls).toEqual([]);
    expect(container.textContent).toContain("You're offline");
    act(() => root?.unmount());
  });
});
