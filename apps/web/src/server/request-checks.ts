/**
 * A state-changing request must come from our own pages: its Origin is ours (SameSite=Lax already
 * withholds the cookie cross-site; this is the second line), and it is JSON, which a cross-site form
 * cannot send, and a cross-site script cannot send without a CORS preflight that this app never
 * answers (docs/adr/0016).
 */
export function isSameOriginJson(headers: Headers, origin: string): boolean {
  const type = headers.get('content-type') ?? '';
  return headers.get('origin') === origin && /^application\/json\s*(;|$)/i.test(type);
}
