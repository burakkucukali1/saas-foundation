// The web app serves one origin, the configured base URL (docs/adr/0040). Locally that is
// http://localhost:<port>, but the same server also answers on 127.0.0.1. Cookies belong to the
// host they were set on, and the language route, login and logout check the Origin against the
// base URL: on 127.0.0.1 the language switcher was refused (403) and no cookie of localhost
// applied. So, locally, every request to 127.0.0.1 is sent to the base URL first.
//
// It is a redirect of next.config.ts, not of the proxy: Next.js treats 127.0.0.1 and localhost as
// one host in the proxy and turns such a redirect into a relative one, which loops. So this module
// is loaded when the config is, at `next dev` and `next build`: it must stay free of server-only
// code, and the redirect is decided then, from WEB_BASE_URL at that time. It reads that value
// without the app's Zod schema on purpose: a bad value means no redirect, never a config that fails
// to load (the proxy and the routes refuse a bad WEB_BASE_URL loudly).

export interface HostRedirect {
  readonly source: string;
  // The `has` tuple is mutable, as Next.js's `Redirect` type expects.
  readonly has: [{ type: 'host'; value: string }];
  readonly destination: string;
  readonly permanent: false;
}

/**
 * The redirects that send 127.0.0.1 to a `localhost` base URL, keeping the path (and Next.js keeps
 * the query). None when the base URL is not `localhost`, so a deployment's origin is left alone.
 */
export function loopbackRedirects(baseUrl: string | undefined): HostRedirect[] {
  if (baseUrl === undefined || !URL.canParse(baseUrl)) return [];
  const base = new URL(baseUrl);
  if (base.hostname !== 'localhost') return [];
  return [
    {
      source: '/:path*',
      // A regular expression of the host name (without the port).
      has: [{ type: 'host', value: String.raw`127\.0\.0\.1` }],
      destination: `${base.origin}/:path*`,
      permanent: false,
    },
  ];
}
