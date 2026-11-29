// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import UpdateToast from '@/components/islands/UpdateToast';
import { $needsRefresh, $updatedInOtherTab, activateUpdate } from '@/stores/install';

const registerOptions = vi.hoisted(() => ({
  current: null as null | { onNeedReload?: () => void; onNeedRefresh?: () => void },
}));
const updateSW = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('virtual:pwa-register', () => ({
  registerSW: (opts: { onNeedReload?: () => void; onNeedRefresh?: () => void }) => {
    registerOptions.current = opts;
    return updateSW;
  },
}));

const { initPwaRegister } = await import('./pwa-register');

/**
 * B21e behaviour contract: clicking Reload on the update toast in one tab must not
 * reload the other tabs (a half-filled expense form there would be lost). The other
 * tabs are told, and reload only when their user chooses to.
 */
describe('service worker update across tabs (B21e)', () => {
  const reload = vi.fn();
  beforeEach(() => {
    reload.mockClear();
    updateSW.mockClear();
    $needsRefresh.set(false);
    $updatedInOtherTab.set(false);
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, reload },
    });
    initPwaRegister();
  });
  afterEach(() => cleanup());

  it('the tab that clicked Reload reloads itself when the new worker takes control', async () => {
    await activateUpdate();
    expect(updateSW).toHaveBeenCalledWith(true);
    registerOptions.current?.onNeedReload?.();
    expect(reload).toHaveBeenCalledTimes(1);
    expect($updatedInOtherTab.get()).toBe(false);
  });

  it('a tab that did not click Reload is NOT reloaded; it is told the app updated elsewhere', () => {
    registerOptions.current?.onNeedReload?.();
    expect(reload).not.toHaveBeenCalled();
    expect($updatedInOtherTab.get()).toBe(true);
  });

  it('that tab shows a Reload button which reloads only on click', async () => {
    $updatedInOtherTab.set(true);
    render(<UpdateToast />);
    expect(screen.getByText(/updated in another tab/i)).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
    screen.getByRole('button', { name: /reload/i }).click();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(updateSW).not.toHaveBeenCalled();
  });
});
