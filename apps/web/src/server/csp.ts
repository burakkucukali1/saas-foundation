// The Content-Security-Policy of every page (docs/adr/0016). Scripts run only with the request's
// nonce, which Next.js puts on its own scripts when it finds the policy in the request headers.
// Styles come from the app's own stylesheet. The logout form ends at Keycloak, so form targets
// include the identity provider's origin.

/**
 * A style attribute a page may carry (docs/adr/0041): the hidden input that Radix renders next to shadcn's Checkbox so a form posts its value, written
 * `position:absolute;pointer-events:none;opacity:0;margin:0;transform:translateX(-100%)`.
 * Its SHA-256, base64. A Radix update that changes the style fails test/csp-styles.test.tsx, and
 * the e2e checks for CSP violations name the new hash.
 */
export const RADIX_FORM_INPUT_STYLE = "'sha256-2cnE1GtP/E924RqY1dke4GjgMTwo242VoJSnZn4Jdcw='";

/**
 * The style attributes of Radix's tabs (docs/adr/0060), by their SHA-256 in the same way: the list's
 * `outline:none` and the open tab's `animation-duration:0s`. Neither can hide or move anything.
 */
export const RADIX_TABS_STYLES = [
  "'sha256-MtxTLcyxVEJFNLEIqbVTaqR4WWr0+lYSZ78AzGmNsuA='",
  "'sha256-PhrR5O1xWiklTp5YfH8xWeig83Y/rhbrdb5whLn1pSg='",
] as const;

/**
 * The one stylesheet a page may add without the nonce (docs/adr/0049): Sonner adds its own when it
 * loads, always the same text, and has no way to pass a nonce. Its SHA-256, base64. A Sonner update
 * that changes the text fails test/csp-toasts.test.ts, which names the new hash.
 */
export const SONNER_STYLESHEET = "'sha256-StEaX+se6YS7pqjzrzMIA0KaX9zF/8zAhvQXZAe5epY='";

/**
 * An empty style element, SHA-256, base64: Sonner puts its element into the page before the text, and
 * the browser checks it both times. It styles nothing, and text put into it later is checked again.
 */
export const EMPTY_STYLESHEET = "'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='";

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
  // In next dev, style-src's 'unsafe-inline' already covers style attributes.
  const attributeStyles: [string, ...string[]][] = development
    ? []
    : [['style-src-attr', "'unsafe-hashes'", RADIX_FORM_INPUT_STYLE, ...RADIX_TABS_STYLES]];
  const directives: [string, ...string[]][] = [
    ['default-src', "'self'"],
    [
      'script-src',
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      ...(development ? ["'unsafe-eval'"] : []),
    ],
    [
      'style-src',
      "'self'",
      ...(development
        ? ["'unsafe-inline'"]
        : [`'nonce-${nonce}'`, SONNER_STYLESHEET, EMPTY_STYLESHEET]),
    ],
    ...attributeStyles,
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
