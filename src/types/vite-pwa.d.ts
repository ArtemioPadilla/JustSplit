declare module 'virtual:pwa-register' {
  export interface RegisterSWOptions {
    immediate?: boolean;
    /** Called instead of an automatic reload when a new worker takes control (Workbox `controlling`). */
    onNeedReload?: () => void;
    onNeedRefresh?: () => void;
    onOfflineReady?: () => void;
    onRegistered?: (sw: ServiceWorkerRegistration | undefined) => void;
    onRegisterError?: (error: unknown) => void;
  }
  export function registerSW(opts?: RegisterSWOptions): (reloadPage?: boolean) => Promise<void>;
}
