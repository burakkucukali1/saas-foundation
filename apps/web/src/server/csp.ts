// The Content-Security-Policy of every page (docs/adr/0016). Scripts run only with the request's
// nonce, which Next.js puts on its own scripts when it finds the policy in the request headers.
// Styles come from the app's own stylesheet. The logout form ends at Keycloak, so form targets
// include the identity provider's origin.

export interface CspOptions {
  readonly nonce: string;
  readonly identityProvider: URL;
  /** Where the browser sends error reports (docs/adr/0027): the DSN's origin, when SENTRY_DSN is set. */
  readonly errorReporting?: string | undefined;
  /** `next dev` needs eval and inline styles for its overlay and hot reloading. */
  readonly development: boolean;
}

export function contentSecurityPolicy({
  nonce,
  identityProvider,
  errorReporting,
  development,
}: CspOptions): string {
  const directives: [string, ...string[]][] = [
    ['default-src', "'self'"],
    [
      'script-src',
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      ...(development ? ["'unsafe-eval'"] : []),
    ],
    ['style-src', "'self'", ...(development ? ["'unsafe-inline'"] : [`'nonce-${nonce}'`])],
    ['img-src', "'self'", 'data:'],
    ['font-src', "'self'"],
    ['connect-src', "'self'", ...(errorReporting === undefined ? [] : [errorReporting])],
    ['object-src', "'none'"],
    ['base-uri', "'none'"],
    ['form-action', "'self'", identityProvider.origin],
    ['frame-ancestors', "'none'"],
  ];
  return directives.map((directive) => directive.join(' ')).join('; ');
}

/** A fresh nonce: 128 random bits, base64. */
export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}
