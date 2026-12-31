/**
 * A fresh random UUIDv4 for a row the user is about to create (plan B21f). A
 * form or dialog takes ONE for its whole life and sends it with every attempt,
 * so a retry after a lost response is the same row rather than a second one.
 * Falls back to `getRandomValues` where `crypto.randomUUID` is missing (it
 * needs a secure context).
 */
export function newRowId(): string {
  const webcrypto = globalThis.crypto;
  if (typeof webcrypto?.randomUUID === 'function') return webcrypto.randomUUID();
  const bytes = webcrypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
