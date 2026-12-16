/** The largest JSON body the browser's routes accept: they take small forms only. */
export const MAX_JSON_BYTES = 16_384;

/**
 * Whether a request declares a body small enough to parse. A request without Content-Length (a
 * chunked body) is refused: its size is unknown until it has been read.
 */
export function hasSmallBody(headers: Headers): boolean {
  const length = headers.get('content-length');
  if (length === null || !/^\d{1,9}$/.test(length)) return false;
  return Number(length) <= MAX_JSON_BYTES;
}

/**
 * A state-changing request with a body must come from our own pages: its Origin is ours (SameSite=Lax
 * already withholds the cookie cross-site; this is the second line), and it is JSON, which a
 * cross-site form cannot send, and a cross-site script cannot send without a CORS preflight that
 * this app never answers (docs/adr/0016).
 */
export function isSameOriginJson(headers: Headers, origin: string): boolean {
  const type = headers.get('content-type') ?? '';
  return isSameOrigin(headers, origin) && /^application\/json\s*(;|$)/i.test(type);
}

/**
 * A DELETE needs our Origin only: no form can send one, and a cross-site script cannot send one
 * without a CORS preflight, which this app never answers.
 */
export function isSameOrigin(headers: Headers, origin: string): boolean {
  return headers.get('origin') === origin;
}
