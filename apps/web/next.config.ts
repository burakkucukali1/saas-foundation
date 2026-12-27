import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

// The Content-Security-Policy needs a nonce per request, so the proxy sets it (src/proxy.ts); the
// headers that do not change are set here for every response.
const SECURITY_HEADERS = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
];

const config: NextConfig = {
  poweredByHeader: false,
  // Workspace packages are TypeScript sources (no build step).
  transpilePackages: [
    '@workspace/logger',
    '@workspace/ui',
    '@workspace/web-core',
    '@workspace/design-tokens',
    '@workspace/error-reporting',
  ],
  // Loaded by Node.js at run time, not bundled: the OpenTelemetry SDK and its exporters are Node.js
  // packages, and Node.js strips the package's TypeScript types itself (docs/adr/0017).
  serverExternalPackages: ['@workspace/telemetry'],
  headers: () => Promise.resolve([{ source: '/:path*', headers: SECURITY_HEADERS }]),
};

export default createNextIntlPlugin('./src/i18n/request.ts')(config);
