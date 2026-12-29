/** A nonce as `newNonce` in server/csp.ts makes it: 16 bytes in base64, 22 characters and two `=`. */
const NONCE_SHAPE = /^[A-Za-z0-9+/]{22}==$/;

/**
 * The nonce of this request, from the `x-nonce` header the proxy sets, for a layout that hands it on
 * (docs/adr/0043). The proxy skips prefetches, so there the header is the client's; only a value in
 * the proxy's shape is taken.
 */
export function requestNonce(header: string | null): string | undefined {
  return header !== null && NONCE_SHAPE.test(header) ? header : undefined;
}
