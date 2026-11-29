import { registerSW } from 'virtual:pwa-register';
import { installChunkRecovery } from '@/lib/chunk-recovery';
import { markNeedsRefresh, markUpdatedInOtherTab, setUpdateActivator } from '@/stores/install';

/**
 * Wire the virtual:pwa-register lifecycle into our Nano Stores.
 *
 * Called once from a module <script> in BaseLayout.astro. Keeping this
 * in its own file (rather than inlining in the layout) gives us a typed
 * import path and a unit-test seam if needed in the future.
 *
 * - onNeedRefresh: a new SW is installed and waiting; flip $needsRefresh
 *   so UpdateToast renders.
 * - onOfflineReady: the app is now offline-capable. No extra UI needed —
 *   OfflineBanner already handles the online/offline transition.
 * - updateSW(true): skip-waiting + activate the new SW; the reload itself
 *   happens in `onNeedReload`, and only in the tab that asked for it.
 */
export function initPwaRegister(): void {
  // On every page, like the worker: a stale chunk after a deploy recovers with one reload (B21e).
  installChunkRecovery();
  // Only the tab whose user clicked Reload may reload on takeover. Workbox otherwise reloads EVERY
  // tab that showed the prompt, discarding half-filled forms in the others (B21e).
  let reloadRequestedHere = false;
  const updateSW = registerSW({
    onNeedReload() {
      if (reloadRequestedHere) window.location.reload();
      else markUpdatedInOtherTab();
    },
    onNeedRefresh() {
      markNeedsRefresh();
    },
    onOfflineReady() {
      // Intentionally no-op — OfflineBanner covers the offline state.
    },
  });

  // Capture the activator so the UpdateToast button can trigger it later.
  setUpdateActivator(async () => {
    reloadRequestedHere = true;
    await updateSW(true);
  });
}

// Type declaration for 'virtual:pwa-register' lives in src/types/vite-pwa.d.ts.
// A file that imports from a module cannot also host a `declare module` block
// for that same module — TypeScript treats inline augmentations in files with
// imports as module augmentation rather than ambient declarations, which causes
// TS2307 / TS2664. The dedicated ambient file has no imports and is picked up
// automatically by TypeScript via tsconfig.json's include glob.
