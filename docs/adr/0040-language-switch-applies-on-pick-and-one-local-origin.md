# 0040. Picking a language applies it, and the local app has one origin

- Status: Accepted
- Date: 2026-12-29
- Amends: docs/adr/0025 (the language switcher)
- Amended by: docs/adr/0044 (the switcher becomes a menu; the form and the local origin stay), docs/adr/0045 (the form sends the query string back too)

## Context

The language switcher did not change the language for the user in their browser, while the e2e tests passed. We reproduced it in Chromium through Playwright against `pnpm web:dev`, with real cookies, and found two causes.

1. **The app on another local name.**
   - The app's configured origin is `WEB_BASE_URL`, `http://localhost:15000`. The same server also answers on `http://127.0.0.1:15000`, and `infra:up` lists the other local endpoints on `127.0.0.1`.
   - On `127.0.0.1`, `POST /preferences/locale` checks the request's `Origin` against the configured origin and refuses it (403, an empty page).
   - Had it passed, the cookie would have been set on `127.0.0.1` while the redirect went to `localhost`, where it does not apply. Login and logout tie the session to `localhost` in the same way.
2. **Picking a language did nothing.**
   - The switcher was a select plus a "Change language" button. Picking a language changed only the select; the page stayed in the old language until the button was clicked.

The cookie itself was sound:

- `__Host-`, `Secure`, `HttpOnly` and `SameSite=Lax` cookies are kept on `http://localhost` (checked in Chromium);
- next-intl's request config reads the cookie before `Accept-Language`;
- pages are dynamic, so no stale copy is served.

**Why the tests did not catch it:**

- they ran only on the configured origin;
- they always clicked the button after picking;
- no test switched the language in the signed-in app area.

## Decision

**Locally, `127.0.0.1` redirects to the `localhost` origin.**

- `next.config.ts` adds the redirect: a host of `127.0.0.1` goes to `WEB_BASE_URL` with the same path and query (307), before the proxy and the routes (`loopbackRedirects` in `apps/web/src/server/loopback-alias.ts`).
- It exists only when `WEB_BASE_URL`'s host is `localhost`, so a deployment's origin is left alone.
- It is decided when the config loads: at `next dev`, and at `next build`, which stores it in the build. So a build for a deployment must run with the deployment's `WEB_BASE_URL`, never a `localhost` one, or its health checks on `127.0.0.1` would get a 307.
- It is a config redirect, not a proxy one: in the proxy, Next.js treats `127.0.0.1` and `localhost` as one host and makes such a redirect relative, which loops.
- `[::1]` is not covered: Next.js's host match cannot read a bracketed address.

**Picking a language applies it.**

- With JavaScript, picking with the pointer submits the switcher's form.
- From the keyboard, the arrow keys only move the choice (in Chromium on Windows each press is a change), and Enter applies it, so a keyboard user is not sent away on the first key.
- The button stays: for the keyboard, and for browsers without JavaScript, where the form works as before.
- Until React has attached its handlers, picking does nothing and the button still works. The select then carries `data-ready`, which the e2e tests wait for.

## Consequences

- A local link, bookmark or tool on `127.0.0.1:15000` lands on `localhost:15000`.
- The route's `Origin` check and the cookie flags are unchanged.
- Verified by:
  - `apps/web/test/loopback-alias.test.ts`;
  - `apps/web/e2e/language.spec.ts`:
    - picking alone changes the text of a public page, survives a reload, and is followed by Keycloak's login page;
    - after signing in, the app area changes back on the same page, and that survives a reload;
    - the arrow keys move the choice without sending anything, and Enter or the button applies it (skipped on macOS, where the arrow keys open the menu);
    - `127.0.0.1` redirects with its path and query, and switching works there;
  - `layout.spec.ts`: the switcher and its button without JavaScript.
- Both causes were reproduced before the fix with ad-hoc Playwright scripts, which were not kept: picking alone left `lang="en"`, and `127.0.0.1` answered 403. The same scripts passed after it, and `language.spec.ts` now covers both cases.
