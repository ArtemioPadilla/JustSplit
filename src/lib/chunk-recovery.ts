/**
 * Recovery from a lazy chunk that fails to load (B21e). After a deploy a stale
 * tab asks for `/_astro/Foo.<oldhash>.js`, which is gone; on a flaky connection
 * the fetch just fails. Either way a reload fetches the fresh HTML and chunk
 * names, so we do that automatically — once. A second failure inside the guard
 * window means a reload will not help, and the UI takes over (ErrorBoundary).
 */

const RELOADED_AT_KEY = 'chunk-recovery.reloaded-at';
/** A reload this recent that still ends in a chunk failure must not loop. */
const GUARD_WINDOW_MS = 60_000;

const CHUNK_MESSAGE =
  /dynamically imported module|Loading chunk [\w-]+ failed|Importing a module script failed/i;

export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === 'ChunkLoadError' || CHUNK_MESSAGE.test(error.message);
}

/** Reloads the page unless it already did within the guard window. Returns whether it reloaded. */
export function reloadForChunkError(
  reload: () => void = () => window.location.reload(),
  now: number = Date.now(),
): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOADED_AT_KEY));
    if (Number.isFinite(last) && last > 0 && now - last < GUARD_WINDOW_MS) return false;
    sessionStorage.setItem(RELOADED_AT_KEY, String(now));
  } catch {
    // Storage blocked: without the guard a reload could loop, so do not reload.
    return false;
  }
  reload();
  return true;
}

/** Vite fires `vite:preloadError` when a dynamic import's preload fails; handle it instead of throwing. */
export function installChunkRecovery(
  target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window,
  reload?: () => void,
): () => void {
  const onPreloadError = (event: Event) => {
    // Stops Vite re-throwing the error into the app; the reload (or the boundary) handles it.
    event.preventDefault();
    reloadForChunkError(reload);
  };
  target.addEventListener('vite:preloadError', onPreloadError);
  return () => target.removeEventListener('vite:preloadError', onPreloadError);
}
