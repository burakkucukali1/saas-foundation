'use client';

import { getNonce, setNonce } from 'get-nonce';

/**
 * Hands the request's CSP nonce to Radix (docs/adr/0050): an open dialog keeps the page behind it
 * from scrolling with a style element, which carries the nonce `get-nonce` holds. The first nonce
 * stays: the policy is the one the document came with, whatever is rendered later. In the browser
 * only, as on the server the module is shared by every request.
 */
export function StyleNonce({ nonce }: { readonly nonce: string }): null {
  if (typeof window !== 'undefined' && getNonce() === undefined) setNonce(nonce);
  return null;
}
