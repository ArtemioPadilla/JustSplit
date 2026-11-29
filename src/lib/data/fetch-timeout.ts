/**
 * A `fetch` that fails instead of hanging (B21e). A server that accepts the
 * connection and then stalls (captive portal, bad cell) otherwise leaves the
 * app on a skeleton forever, while a 500 already gives an error with Retry.
 *
 * Built on AbortController + a timer rather than `AbortSignal.timeout/any`,
 * which older browsers lack. Storage transfers are exempt: a receipt upload on
 * a slow connection is legitimately long, not hung.
 */
export const REQUEST_TIMEOUT_MS = 15_000;

const EXEMPT_PATH = /\/storage\/v1\//;

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

export function createTimeoutFetch(
  timeoutMs: number = REQUEST_TIMEOUT_MS,
  base: typeof fetch = (...args) => fetch(...args),
): typeof fetch {
  return async (input, init) => {
    if (EXEMPT_PATH.test(urlOf(input))) return base(input, init);

    const controller = new AbortController();
    const callerSignal =
      init?.signal ??
      (typeof Request !== 'undefined' && input instanceof Request ? input.signal : undefined);
    const onCallerAbort = () => controller.abort(callerSignal?.reason);
    if (callerSignal?.aborted) onCallerAbort();
    else callerSignal?.addEventListener('abort', onCallerAbort, { once: true });

    const timer = setTimeout(
      () => controller.abort(new DOMException('The request timed out.', 'TimeoutError')),
      timeoutMs,
    );
    try {
      return await base(input, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    }
  };
}
