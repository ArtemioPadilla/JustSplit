// Test-only stand-in for Vite PWA's virtual module (it exists only inside a real Vite build).
// Tests replace it with vi.mock('virtual:pwa-register', ...); this just makes the id resolvable.
export function registerSW(): (reloadPage?: boolean) => Promise<void> {
  return async () => {};
}
