import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkDependencies } from '../src/deps/check-deps.ts';

// Each case writes a small tree to a fresh temporary folder (outside the repository, whose `.tmp/`
// folders the rules exclude) and runs dependency-cruiser on it with the real rules. Links are
// directory junctions on Windows (no privileges needed) and symlinks elsewhere, as pnpm makes them.
const dirs: string[] = [];

type Files = Readonly<Record<string, string>>;
/** Link path -> target path, both relative to the tree. */
type Links = Readonly<Record<string, string>>;

function tree(files: Files, links: Links = {}): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'check-deps-'));
  dirs.push(dir);
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), content);
  }
  for (const [link, target] of Object.entries(links)) {
    mkdirSync(path.dirname(path.join(dir, link)), { recursive: true });
    symlinkSync(path.join(dir, target), path.join(dir, link), 'junction');
  }
  return dir;
}

/** A stand-in for an npm package at `folder`, so imports of it resolve without installing anything. */
function fakePackage(name: string, folder = `node_modules/${name}`): Files {
  return {
    [`${folder}/package.json`]: JSON.stringify({ name, version: '1.0.0', main: 'index.js' }),
    [`${folder}/index.js`]: 'module.exports = {};\n',
  };
}

/** A workspace package in packages/<name>, linked into node_modules/@workspace/<name> like pnpm does. */
function workspacePackage(name: string): { files: Files; links: Links } {
  return {
    files: {
      [`packages/${name}/package.json`]: JSON.stringify({
        name: `@workspace/${name}`,
        exports: { '.': './src/index.ts' },
      }),
      [`packages/${name}/src/index.ts`]: `export const ${name} = 1;\n`,
    },
    links: { [`node_modules/@workspace/${name}`]: `packages/${name}` },
  };
}

function check(files: Files, links: Links = {}): { ok: boolean; output: string } {
  return checkDependencies(tree(files, links));
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const db = workspacePackage('db');
const http = workspacePackage('http');
const testing = workspacePackage('testing');

describe('dependency rules', { timeout: 60_000 }, () => {
  it('accepts a service whose layers depend inward', () => {
    const result = check(
      {
        ...fakePackage('zod'),
        ...fakePackage('devonly'),
        ...db.files,
        ...http.files,
        'services/orders/package.json': JSON.stringify({
          name: 'orders',
          dependencies: { zod: '1.0.0', '@workspace/db': '1', '@workspace/http': '1' },
          devDependencies: { devonly: '1.0.0' },
        }),
        'services/orders/src/domain/order.ts': 'export const order = 1;\n',
        'services/orders/src/application/place.ts':
          "import { z } from 'zod';\nimport { order } from '../domain/order.ts';\nexport const place = [z, order];\n",
        'services/orders/src/infrastructure/repo.ts':
          "import { db } from '@workspace/db';\nimport { place } from '../application/place.ts';\nexport const repo = [db, place];\n",
        'services/orders/src/presentation/http.ts':
          "import type { Dev } from 'devonly';\nimport { http } from '@workspace/http';\nimport { place } from '../application/place.ts';\nexport const handler = [http, place] as unknown as Dev;\n",
        'services/orders/src/main.ts':
          "import { repo } from './infrastructure/repo.ts';\nimport { handler } from './presentation/http.ts';\nexport const main = [repo, handler];\n",
      },
      { ...db.links, ...http.links },
    );
    expect(result.output).toContain('no dependency violations found');
    expect(result.ok).toBe(true);
  });

  it('accepts a page that reaches the backend-for-frontend through session.ts only', () => {
    const result = check({
      'apps/web/src/server/session-store.ts': 'export const store = 1;\n',
      'apps/web/src/server/session.ts':
        "import { store } from './session-store.ts';\nexport const user = store;\n",
      'apps/web/src/app/page.tsx':
        "import { user } from '../server/session.ts';\nexport const page = user;\n",
    });
    expect(result.output).toContain('no dependency violations found');
    expect(result.ok).toBe(true);
  });

  it('accepts a route handler that uses the access token and the tenant data', () => {
    const result = check({
      'apps/web/src/server/access-token.ts': 'export const token = 1;\n',
      'apps/web/src/server/tenant-data.ts':
        "import { token } from './access-token.ts';\nexport const data = token;\n",
      'apps/web/src/app/api/x/route.ts':
        "import { token } from '../../../server/access-token.ts';\nexport const GET = token;\n",
      'apps/web/src/app/t/page.tsx':
        "import { data } from '../../server/tenant-data.ts';\nexport const page = data;\n",
    });
    expect(result.output).toContain('no dependency violations found');
    expect(result.ok).toBe(true);
  });

  it("accepts the payment provider's SDK in its billing adapter and that adapter's tests", () => {
    const result = check({
      ...fakePackage('stripe'),
      'services/billing/package.json': JSON.stringify({
        name: 'billing',
        dependencies: { stripe: '1.0.0' },
      }),
      'services/billing/src/infrastructure/stripe/provider.ts':
        "import Stripe from 'stripe';\nexport const provider = Stripe;\n",
      'services/billing/test/stripe.test.ts':
        "import Stripe from 'stripe';\nexport const fixture = Stripe;\n",
    });
    expect(result.output).toContain('no dependency violations found');
    expect(result.ok).toBe(true);
  });

  const violations: readonly (readonly [string, string, Files, Links?])[] = [
    [
      'payment-sdk-only-in-its-adapter',
      'another adapter of the billing service',
      {
        ...fakePackage('stripe'),
        'services/billing/src/infrastructure/postgres-store.ts':
          "import Stripe from 'stripe';\nexport const store = Stripe;\n",
      },
    ],
    [
      'payment-sdk-only-in-its-adapter',
      'the web app',
      {
        ...fakePackage('stripe'),
        'apps/web/src/server/billing.ts':
          "import Stripe from 'stripe';\nexport const billing = Stripe;\n",
      },
    ],
    [
      'payment-sdk-only-in-its-adapter',
      "a page importing the provider's browser package",
      {
        ...fakePackage('@stripe/stripe-js'),
        'apps/web/package.json': JSON.stringify({
          name: 'web',
          dependencies: { '@stripe/stripe-js': '1.0.0' },
        }),
        'apps/web/src/app/page.tsx':
          "import { loadStripe } from '@stripe/stripe-js';\nexport const page = loadStripe;\n",
      },
    ],
    [
      'domain-is-pure',
      'a relative import of another layer',
      {
        'services/orders/src/infrastructure/repo.ts': 'export const repo = 1;\n',
        'services/orders/src/domain/order.ts':
          "import { repo } from '../infrastructure/repo.ts';\nexport const order = repo;\n",
      },
    ],
    [
      'domain-is-pure',
      'an npm package',
      {
        ...fakePackage('pino'),
        'services/orders/src/domain/order.ts':
          "import pino from 'pino';\nexport const order = pino;\n",
      },
    ],
    [
      'application-depends-inward',
      'express',
      {
        ...fakePackage('express'),
        'services/orders/src/application/place.ts':
          "import express from 'express';\nexport const place = express;\n",
      },
    ],
    [
      'application-depends-inward',
      'a type-only import of a package that is not installed',
      {
        'services/orders/src/application/place.ts':
          "import type { Request } from 'express';\nexport type Place = Request;\n",
      },
    ],
    [
      'application-depends-inward',
      "pg through pnpm's real path",
      {
        ...fakePackage('pg', 'node_modules/.pnpm/pg@1.0.0/node_modules/pg'),
        'services/orders/src/application/place.ts':
          "import pg from 'pg';\nexport const place = pg;\n",
      },
      { 'node_modules/pg': 'node_modules/.pnpm/pg@1.0.0/node_modules/pg' },
    ],
    [
      'application-depends-inward',
      'a workspace package through its node_modules link',
      {
        ...db.files,
        'services/orders/src/application/place.ts':
          "import { db } from '@workspace/db';\nexport const place = db;\n",
      },
      db.links,
    ],
    [
      'application-depends-inward',
      'a Node built-in',
      {
        'services/orders/src/application/place.ts':
          "import { readFileSync } from 'node:fs';\nexport const place = readFileSync;\n",
      },
    ],
    [
      'adapters-do-not-meet',
      'presentation importing infrastructure',
      {
        'services/orders/src/infrastructure/repo.ts': 'export const repo = 1;\n',
        'services/orders/src/presentation/http.ts':
          "import { repo } from '../infrastructure/repo.ts';\nexport const http = repo;\n",
      },
    ],
    [
      'presentation-has-no-persistence',
      'the db package',
      {
        ...db.files,
        'services/orders/src/presentation/http.ts':
          "import { db } from '@workspace/db';\nexport const http = db;\n",
      },
      db.links,
    ],
    [
      'infrastructure-has-no-http',
      'express',
      {
        ...fakePackage('express'),
        'services/orders/src/infrastructure/repo.ts':
          "import express from 'express';\nexport const repo = express;\n",
      },
    ],
    [
      'no-cross-service',
      'another service',
      {
        'services/billing/src/domain/invoice.ts': 'export const invoice = 1;\n',
        'services/orders/src/main.ts':
          "import { invoice } from '../../billing/src/domain/invoice.ts';\nexport const main = invoice;\n",
      },
    ],
    [
      'no-cross-service',
      'a service from an example',
      {
        'services/billing/src/domain/invoice.ts': 'export const invoice = 1;\n',
        'examples/demo/src/main.ts':
          "import { invoice } from '../../../services/billing/src/domain/invoice.ts';\nexport const main = invoice;\n",
      },
    ],
    [
      'apps-use-service-apis',
      'an app importing a service',
      {
        'services/billing/src/domain/invoice.ts': 'export const invoice = 1;\n',
        'apps/web/src/page.ts':
          "import { invoice } from '../../../services/billing/src/domain/invoice.ts';\nexport const page = invoice;\n",
      },
    ],
    [
      'pages-get-no-tokens',
      'a page importing the session store',
      {
        'apps/web/src/server/session-store.ts': 'export const store = 1;\n',
        'apps/web/src/app/page.tsx':
          "import { store } from '../server/session-store.ts';\nexport const page = store;\n",
      },
    ],
    [
      'pages-get-no-tokens',
      'a helper under src/app importing the access token',
      {
        'apps/web/src/server/access-token.ts': 'export const token = 1;\n',
        'apps/web/src/app/t/helper.ts':
          "import { token } from '../../server/access-token.ts';\nexport const helper = token;\n",
      },
    ],
    [
      'pages-get-no-tokens',
      'a page importing openid-client',
      {
        ...fakePackage('openid-client'),
        'apps/web/package.json': JSON.stringify({
          name: 'web',
          dependencies: { 'openid-client': '1.0.0' },
        }),
        'apps/web/src/app/page.tsx':
          "import oidc from 'openid-client';\nexport const page = oidc;\n",
      },
    ],
    [
      'apps-report-errors-through-telemetry',
      'the web server importing the Node error reporter itself',
      {
        'packages/error-reporting/package.json': JSON.stringify({
          name: '@workspace/error-reporting',
          exports: { './node': './src/node.ts' },
        }),
        'packages/error-reporting/src/node.ts': 'export const reportError = 1;\n',
        'apps/web/src/instrumentation.ts':
          "import { reportError } from '@workspace/error-reporting/node';\nexport const report = reportError;\n",
      },
      { 'node_modules/@workspace/error-reporting': 'packages/error-reporting' },
    ],
    [
      'shared-code-does-not-depend-on-services',
      'a package',
      {
        'services/orders/src/main.ts': 'export const main = 1;\n',
        'packages/util/src/index.ts':
          "import { main } from '../../../services/orders/src/main.ts';\nexport const util = main;\n",
      },
    ],
    [
      'shared-code-does-not-depend-on-services',
      'tooling',
      {
        'services/orders/src/main.ts': 'export const main = 1;\n',
        'tooling/scripts/src/cli.ts':
          "import { main } from '../../../services/orders/src/main.ts';\nexport const cli = main;\n",
      },
    ],
    [
      'nothing-depends-on-examples',
      'a service importing an example',
      {
        'examples/sample/src/main.ts': 'export const sample = 1;\n',
        'services/orders/src/main.ts':
          "import { sample } from '../../../examples/sample/src/main.ts';\nexport const main = sample;\n",
      },
    ],
    [
      'source-does-not-import-tests',
      'a test file',
      {
        'packages/util/test/helper.ts': 'export const helper = 1;\n',
        'packages/util/src/index.ts':
          "import { helper } from '../test/helper.ts';\nexport const util = helper;\n",
      },
    ],
    [
      'source-does-not-import-tests',
      'the testing package',
      {
        ...testing.files,
        'services/orders/src/main.ts':
          "import { testing } from '@workspace/testing';\nexport const main = testing;\n",
      },
      testing.links,
    ],
    [
      'source-does-not-use-dev-dependencies',
      'a devDependency at run time',
      {
        ...fakePackage('devonly'),
        'services/orders/package.json': JSON.stringify({
          name: 'orders',
          devDependencies: { devonly: '1.0.0' },
        }),
        'services/orders/src/main.ts': "import dev from 'devonly';\nexport const main = dev;\n",
      },
    ],
    [
      'no-unresolvable-in-source',
      'a missing module',
      {
        'packages/util/src/index.ts':
          "import { gone } from './gone.ts';\nexport const util = gone;\n",
      },
    ],
    [
      'no-circular',
      'two modules importing each other',
      {
        'packages/util/src/a.ts': "import { b } from './b.ts';\nexport const a = () => b;\n",
        'packages/util/src/b.ts': "import { a } from './a.ts';\nexport const b = () => a;\n",
      },
    ],
  ];

  const cases = violations.map(([rule, label, files, links]) => ({ rule, label, files, links }));
  it.each(cases)('reports $rule for $label', ({ rule, files, links }) => {
    const result = check(files, links);
    expect(result.ok).toBe(false);
    expect(result.output).toContain(rule);
  });
});
