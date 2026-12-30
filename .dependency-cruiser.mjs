// Dependency rules (docs/adr/0007), checked by `pnpm check:deps` in `pnpm verify`; every rule has a
// fixture that breaks it in tooling/scripts/test/check-deps.test.ts.
// Paths are relative to the repository root. Workspace packages resolve to their real folders
// (packages/<name>/src/...), npm packages to node_modules/<name>/ or node_modules/.pnpm/.../node_modules/<name>/.

const SERVICE = '^(services|examples)/([^/]+)/';
const SOURCE = '^(packages|services|examples|apps)/[^/]+/src/';

/** An npm package by name, its type definitions included, resolved or not (type-only imports). */
const npm = (names) => `(^|node_modules/)(@types/)?(${names})(/|$)`;

const PERSISTENCE = ['^packages/db/', npm('pg|pg-pool|node-pg-migrate')];
const HTTP = ['^packages/http/', npm('express|express-serve-static-core')];

/** @type {import('dependency-cruiser').IConfiguration} */
export default {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'Circular imports make layers and packages impossible to reason about.',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-unresolvable-in-source',
      severity: 'error',
      comment:
        'Every import of production code resolves to a declared dependency, so the other rules can see it.',
      from: { path: SOURCE },
      to: { couldNotResolve: true },
    },
    {
      name: 'domain-is-pure',
      severity: 'error',
      comment: 'Domain code imports only domain code of its own service: no frameworks, no I/O.',
      from: { path: `${SERVICE}src/domain/` },
      to: { pathNot: '^$1/$2/src/domain/' },
    },
    {
      name: 'application-depends-inward',
      severity: 'error',
      comment:
        'Use cases import only the domain, the application layer and zod: an allowlist, so a new adapter library cannot slip in.',
      from: { path: `${SERVICE}src/application/` },
      to: { pathNot: ['^$1/$2/src/(domain|application)/', npm('zod')] },
    },
    {
      name: 'adapters-do-not-meet',
      severity: 'error',
      comment:
        'Presentation and infrastructure are both outer layers; only the composition root (src/main.ts) joins them.',
      from: { path: `${SERVICE}src/(presentation|infrastructure)/` },
      to: { path: '^$1/$2/src/(presentation|infrastructure)/', pathNot: '^$1/$2/src/$3/' },
    },
    {
      name: 'presentation-has-no-persistence',
      severity: 'error',
      comment: 'Handlers reach data through use cases, never through the database directly.',
      from: { path: `${SERVICE}src/presentation/` },
      to: { path: PERSISTENCE },
    },
    {
      name: 'infrastructure-has-no-http',
      severity: 'error',
      comment: 'Adapters for the ports know nothing about the HTTP layer.',
      from: { path: `${SERVICE}src/infrastructure/` },
      to: { path: HTTP },
    },
    {
      name: 'no-cross-service',
      severity: 'error',
      comment:
        'A service never imports another service or an app: use its API or its events (database per service).',
      from: { path: SERVICE },
      to: { path: '^(services|examples|apps)/', pathNot: '^$1/$2/' },
    },
    {
      name: 'apps-use-service-apis',
      severity: 'error',
      comment: 'Apps call services over their APIs, never import their code.',
      from: { path: '^apps/' },
      to: { path: '^(services|examples)/' },
    },
    {
      name: 'pages-get-no-tokens',
      severity: 'error',
      comment:
        'Pages and layouts reach the backend-for-frontend only through src/server/session.ts, src/server/tenant-data.ts and src/server/account-data.ts, which give them data and no tokens, so none can reach a client component (docs/adr/0009, 0016, 0050).',
      // Pages and layouts, and the helpers they may import (every .ts under src/app but route.ts).
      from: { path: '^apps/([^/]+)/src/app/.+[.]tsx?$', pathNot: '/route[.]ts$' },
      to: {
        path: ['^apps/$1/src/server/', npm('redis|@redis/client|openid-client')],
        pathNot: '^apps/$1/src/server/(session|tenant-data|account-data)[.]ts$',
      },
    },
    {
      name: 'apps-report-errors-through-telemetry',
      severity: 'error',
      comment:
        'An app server reaches the Node error reporter only through @workspace/telemetry/web, which Node loads unbundled: a bundled copy of @workspace/error-reporting/node would be a second SDK that is never started, and reportError would do nothing (docs/adr/0027).',
      from: { path: '^apps/[^/]+/src/' },
      to: { path: '^packages/error-reporting/src/node[.]ts$' },
    },
    {
      name: 'payment-sdk-only-in-its-adapter',
      severity: 'error',
      comment:
        "A payment provider's SDK is imported only by its adapter in the billing service (and that adapter's tests), so switching provider is a new adapter, and no other code (the web app least of all) can reach card data or keys (docs/adr/0037).",
      from: { pathNot: '^services/billing/(src/infrastructure/stripe|test|test-integration)/' },
      // stripe, and its scoped packages such as @stripe/stripe-js for the browser.
      to: { path: npm('stripe|@stripe/[^/]+') },
    },
    {
      name: 'shared-code-does-not-depend-on-services',
      severity: 'error',
      comment: 'Packages and tooling are shared; they never import services, examples or apps.',
      from: { path: '^(packages|tooling)/' },
      to: { path: '^(services|examples|apps)/' },
    },
    {
      name: 'nothing-depends-on-examples',
      severity: 'error',
      comment: 'examples/ must stay deletable (docs/adr/0003).',
      from: { pathNot: '^examples/' },
      to: { path: '^examples/' },
    },
    {
      name: 'source-does-not-import-tests',
      severity: 'error',
      comment: 'Production code never imports test code, test helpers or repository tooling.',
      from: { path: SOURCE, pathNot: '^packages/testing/' },
      to: { path: ['/(test|test-integration)/', '^packages/testing/', '^tooling/'] },
    },
    {
      name: 'source-does-not-use-dev-dependencies',
      severity: 'error',
      comment:
        'Production code imports only dependencies the image installs (type-only imports are fine). A peer dependency, also listed as a dev dependency so the package can be tested, is installed by the app that uses the package.',
      from: { path: SOURCE },
      to: { dependencyTypes: ['npm-dev'], dependencyTypesNot: ['type-only', 'npm-peer'] },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: {
      path: [
        '(^|/)node_modules/\\.pnpm/.+/node_modules/.+/node_modules/',
        '\\.tmp/',
        // Build output of the web app (Next.js) and Playwright reports.
        '(^|/)\\.next/',
        '(^|/)(test-results|playwright-report)/',
      ],
    },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default'],
      extensions: ['.ts', '.js', '.mjs', '.cjs', '.json'],
      mainFields: ['module', 'main', 'types'],
    },
  },
};
