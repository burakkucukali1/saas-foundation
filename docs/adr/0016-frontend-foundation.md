# 0016. Build the frontend on one theme file, a typed backend-for-frontend and tenant URLs

- Status: Accepted
- Date: 2026-12-16
- Amended by: docs/adr/0017 (the sample service runs locally; role deletion), docs/adr/0025 (a language switcher: a cookie of the viewer's choice goes before `Accept-Language`), docs/adr/0027 (`connect-src` gains Sentry's origin when SENTRY_DSN is set), docs/adr/0041 (shadcn/ui components through its CLI, with Radix; shadcn's variable names from the theme file; one hashed style attribute), docs/adr/0043 (the nonce also reaches next-themes, on the server and in the browser, for its inline script and its transition-blocking style element; the layout takes it from `x-nonce` only in the proxy's shape), docs/adr/0049 (Sonner's stylesheet is allowed by its hash), docs/adr/0050 (pages may also read `account-data.ts`), docs/adr/0051 (the sidebar asks for an upgrade from the browser), docs/adr/0056 (Turkish is a third locale, and every text exists in all of them)

## Context

Stage 9 adds the frontend foundation the products build on (docs/adr/0004). It covers the theme, the components, the shared web code, translations, server state and the tenant switcher. A product must be able to restyle every component by changing one file. Pages must show only the data of the tenant in their URL, and only to a member of it. Tokens stay on the server (docs/adr/0009).

## Decision

### Theme and components

- **One theme file:** `packages/design-tokens/tokens.json`.
  - Zod parses it. The keys are fixed, and the values are restricted to `#rrggbb` colors, `rem` lengths, font weights and font lists, so the file cannot inject CSS.
  - `themeCss()` turns it into Tailwind CSS v4's `@theme` block. The block starts with `--*: initial`, which removes Tailwind's defaults, so only tokens exist: `bg-primary` works, `bg-blue-500` produces nothing.
  - TypeScript types (`ColorToken` and others) come from the schema.
  - The web app generates `src/app/theme.css` before `next dev` and `next build` (gitignored).
- **`@workspace/ui`:** shadcn/ui-style components, owned here, styled only with token classes: `Button`, `Card` (with header, title, description and content), `Label`, `Input`, `Select`, `Alert`, `Badge`.
  - No Radix primitive is needed yet. The `Select` is native, which gives keyboard, screen reader and mobile behaviour for free. A Radix primitive comes with the first component that needs one, such as a dialog or a menu.
  - No `tailwind-merge` or `class-variance-authority`: variants are small maps, and the components do not override each other's classes.
- **Theme lint:** the ESLint rule `theme/no-literal-styles` (`tooling/eslint-config/theme-rule.js`) reports:
  - literal colors (`#…`, `rgb()`, `oklch()` and the other color functions);
  - literal lengths (`px`, `rem`, `em`, `vh` and the like);
  - Tailwind arbitrary values and properties (`w-[13px]`, `[mask-type:alpha]`);
  - Tailwind palette classes (`bg-blue-500`);
  - inline `style` attributes.

  It applies to the components of `ui`, of `web-core` and of `apps/web/src/app`. A test in `tooling/scripts` reads each package's ESLint config and fails if the rule is off for those files.

### Shared web code: `@workspace/web-core`

- `createApiClient`:
  - parses every 2xx body with Zod, and answers 502 for a body that does not match;
  - turns an error status into an `ApiError`, keeping only the parts of a problem body it can parse;
  - refuses a path that could leave the base URL, follows no redirects and times out after 10 s;
  - `apiPath` encodes each interpolated value as one path segment, and refuses an empty value, `.` and `..`;
  - it sends GET and POST only, the methods in use; another comes with its first caller.

  The backend-for-frontend uses it towards the services, adding the user's token. The browser uses it towards the backend-for-frontend.

- **Why a package of its own:** every product app copies the foundation and needs the same client, query setup and switcher (docs/adr/0003, 0004). Today `apps/web` is its only consumer; the package keeps that code out of the app the products replace. `react`, `next` and `@tanstack/react-query` are peer dependencies, so the app supplies one copy of each.
- **TanStack Query:** a new `QueryClient` per server request and one in the browser. Server components prefetch with `query()` and pass the result through `HydrationBoundary`. Queries do not retry a 4xx.
- **next-intl, without locale routing:** the locale comes from `Accept-Language` (`negotiateLocale`), or the viewer's choice in a cookie (docs/adr/0025), so URLs carry the tenant only. Every page is dynamic anyway, because it reads the session, so next-intl's static rendering limits and Cache Components do not apply. `keyDifferences` backs the test that every locale has the same keys. The app has `en` (the default) and `de` as a second locale, to prove the setup; products choose their own.
- `TenantSwitcher` (a client component) only navigates to `/t/<slug>`. The server resolves the tenant again on every request, so the choice grants nothing.
- `ErrorFallback` never shows an error's message.

### Tenant pages in the web app

- **URL:** `/t/{tenantSlug}`. The page asks the tenancy service for the tenant (`GET /tenants/{slug}` with the user's token), and that call checks the membership.
  - A tenant the user is not a member of is "not found" (404). The answer is the same whether the tenant exists or not, in pages and in the API.
  - The slug is only a name to look up; the tenant id always comes from the tenancy service (docs/adr/0010).
- **Server-only modules:** `src/server/tenant-data.ts` gives pages data and never a token. The dependency rule `pages-get-no-tokens` now allows `session.ts` and `tenant-data.ts` only, and covers every `.ts` and `.tsx` file under `src/app` except route handlers (`route.ts`), which need the token. `access-token.ts` and `route-responses.ts` import `server-only`, so a client component that imports them fails to build.
- **The sample page** shows the tenant's roles from the access service, and creates one. The tenant's own data then differs between tenants without the sample service, which the local infrastructure does not run (docs/adr/0003: the sample stays deletable, and nothing in `apps/web` refers to it). Stage 10: the sample now runs locally as a consumer of the access service's events; the only mention of it in `apps/web` is a removable block in the observability test (docs/adr/0017).
- **The browser's JSON routes:** `/api/tenants/{slug}/roles` (GET, POST).
  - **No CSRF token.** A state-changing request must have our own `Origin` and `content-type: application/json`. A cross-site form cannot send JSON, and a cross-site script cannot send it without a CORS preflight, which this app never answers. Together with SameSite=Lax, this replaces the CSRF tokens deferred from docs/adr/0009.
  - A body must declare its `Content-Length`, at most 16 KiB; otherwise the route answers 413 before reading it.
  - Errors are problem details without internals. Unexpected ones, and a failed prefetch, are logged by name and status only.
- **Content-Security-Policy:** set per request by the proxy, with a fresh 128-bit nonce.
  - `script-src 'self' 'nonce-…' 'strict-dynamic'`, `object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'`.
  - `form-action 'self' <Keycloak origin>`, because the logout form ends at Keycloak.
  - `next dev` also gets `'unsafe-eval'` and inline styles.
  - `next.config.ts` adds `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options: DENY`, `Permissions-Policy` and `Cross-Origin-Opener-Policy`.

### Local services

`pnpm web:dev|web:start|web:e2e` migrate and start the tenancy and access services as local processes against the local infrastructure (`tooling/scripts/src/web/local-services.ts`). They listen on ports `portBase+400` and `+401`, and the runner waits for `/health/ready`. Stage 10: the sample service runs too, on `portBase+402`, and every process has the telemetry preload (docs/adr/0017). `web:e2e` then provisions three fictional tenants through the real provisioning CLI (`e2e-fixtures.ts`): alice owns `e2e-north` and `e2e-south`, and bob owns `e2e-west`.

### Dependencies

- New: `tailwindcss`, `@tailwindcss/postcss`, `postcss`, `@tanstack/react-query`, `next-intl` and `server-only` (in the web app), plus `@axe-core/playwright`.
- `next-intl` is pinned to 4.17.2: 4.17.3 was younger than the 3-day `minimumReleaseAge`.
- next-intl pulls in `@swc/core` and `@parcel/watcher` for its message extractor, which this app does not use. Their install scripts are denied in `pnpm-workspace.yaml`; both ship prebuilt binaries.
- A library's peer dependency (`react`, `next` in `web-core`) is no longer reported as a dev-only import (`.dependency-cruiser.mjs`).

## Consequences

- Since Stage 13, times are formatted in UTC (`timeZone` in `src/i18n/request.ts`), labelled as such: the server does not know the browser's time zone (ADR 0020).

- A product restyles everything by editing `tokens.json`. A component cannot bypass it without failing the lint.
- Every page reads the session, so none is static. That is the price of per-user, per-tenant pages, and it also lets next-intl work without locale routing.
- `web:dev` needs the local infrastructure and starts two services. With them, `pnpm cli tenant create` now runs end to end locally too: the access service answers the owner step.
- Verified by tests:
  - **Theme**, Playwright on static markup (`pnpm ui:test`, CI job `ui`):
    - every exported component appears in the gallery;
    - each component's computed colors, radii, font sizes, weights, families and spacing equal the values in `tokens.json`, and then a fixture theme's;
    - the fixture differs from the theme file in every value checked;
    - the component sources and the rendered markup are the same in both runs;
    - Tailwind's palette is absent;
    - axe finds no violations with either theme.

    CI then copies the fixture over `tokens.json`, runs the tests again, and checks that `git status` shows that file as the only change.

    Pointing the primary button at another token fails both theme runs.

  - **Lint:** RuleTester cases for every kind of literal, in strings and in JSX, and for valid token classes; the rule is on in each package's config.
  - **Unit tests:**
    - the theme schema refuses unknown keys, missing keys and CSS-injecting values;
    - the API client parses, maps errors, keeps bodies that are not JSON out of errors, and refuses paths that leave the base URL;
    - locale negotiation;
    - locale key parity, and no empty message;
    - the same-origin JSON check and the body size cap;
    - the CSP's directives and nonce;
    - the service URLs in the configuration.
  - **End to end** (`pnpm web:e2e`, local services, Chromium):
    - alice picks North and creates a role, switches to South and does not see it, creates South's own role, then switches back and sees only North's, also after a reload. Making `rolesOf` read the user's first tenant instead of the given one fails this test;
    - bob's tenant is 404 for alice, like a tenant that does not exist, in pages and in the API;
    - a role cannot be created from another origin, as a form, without a session, with an invalid body (422), or in bob's tenant (404, the same answer as for a tenant that does not exist);
    - axe passes on the tenant page and the home page;
    - the CSP and security headers are present, and the browser reports no CSP violation;
    - `Accept-Language: de` gives the German page.
- **Not decided here:**
  - The administrative revocation route (docs/adr/0013) waits for platform administration.
  - A locale switcher (a cookie overriding `Accept-Language`) comes when a product needs one. **Done in Stage 18** (docs/adr/0025).
  - Radix primitives come with the first component that needs one. **Done in Stage 37** (docs/adr/0041).
  - `Strict-Transport-Security` is left to the hosting's TLS terminator, which knows the domain; local development is plain HTTP.
  - The theme script of the web app runs `packages/design-tokens/src/generate-cli.ts` by relative path; a bin entry comes if a second app needs it.
- **Accepted:** the end-to-end tests add roles with unique names and do not delete them (the web app has no delete yet), so the local e2e tenants collect roles. `pnpm infra:down` with its volumes resets them. **Done in Stage 10:** the web app deletes roles, and the tests delete theirs (docs/adr/0017).
