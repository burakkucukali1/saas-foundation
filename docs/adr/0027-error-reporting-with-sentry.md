# 0027. Report errors to Sentry, off without a DSN, with events built from an allowlist

- Status: Accepted
- Amended by: docs/adr/0029 (`pnpm sentry:check` sends a test event)
- Date: 2026-12-27

## Context

Errors so far reach the logs (Loki) and the traces (Tempo) only. The task asked for:

- Sentry error reporting for the web app (server and browser) and the services;
- configuration only through environment variables (DSN, environment, release); without a DSN it
  must do nothing;
- the logger's redaction rules reused, and no tokens, passwords, cookies or request bodies sent;
  only the tenant id and the request id attached;
- the Content-Security-Policy's `connect-src` updated if needed, and the variables documented in
  `.env.example` with placeholders.

The services and the web server already run an OpenTelemetry SDK of their own (ADR 0017). Sentry's
JavaScript SDK version 11 is the current one (11.29.0, 2026-12-21). Its documentation (checked
2026-12-27) says:

- it no longer sets up OpenTelemetry unless `enableOpenTelemetrySetup` is true;
- tracing is off while `tracesSampleRate` and `tracesSampler` are unset;
- an unset or empty DSN sends nothing;
- `sendDefaultPii` is replaced by `dataCollection`, and an unset `dataCollection` collects
  everything (user, cookies, headers, bodies, query strings, local variables, source lines).

## Decision

- **A package `@workspace/error-reporting`**, with three entry points:
  - the index (no SDK): the configuration only (`readErrorReportingConfig`, `ingestOrigin`);
  - `./node`, for services and the web server: `startErrorReporting(service, env, options)`,
    `reportError(error, { tenantId, requestId })` and `flushErrorReporting()`. The telemetry
    shutdowns (`shutdownTelemetry`, `shutdownWebTelemetry`) call the flush, so a report made just
    before a restart is still sent;
  - `./browser`, for the pages: `startBrowserErrorReporting(config, service)`.

  Node and browser are two implementations of the same options.

- **Configuration:** `SENTRY_DSN`, `SENTRY_ENVIRONMENT` (default `local`) and `SENTRY_RELEASE`
  (optional), parsed with Zod; an empty value counts as unset.
  - Without a DSN nothing is started, `reportError` returns at once, and the page loads no SDK.
  - A malformed value stops the process, naming the variable and never its value.
  - Plain `http` is accepted only to this machine (the fake Sentry of the tests).
- **Errors only.** No tracing options, `defaultIntegrations: false`, and only these integrations:
  - Node: uncaught exceptions (Sentry ends the process only when no other listener, such as
    Next.js's, is there); unhandled rejections; linked errors (`cause`);
  - browser: the global handlers (`onerror`, `onunhandledrejection`); linked errors.

  What an unhandled rejection does once reported is the `unhandledRejections` option:
  - `crash` for the services (Sentry's `strict` mode): the process ends, as Node ends it without a
    listener. @sentry/node 11.29.0 skips `AbortError` and `AI_NoOutputGeneratedError` rejections in
    every mode, unreported and without ending the process, and its `ignore` option cannot remove
    them. A listener of ours raises those again, so they too end the process, as before;
  - `keep` for the web server (Sentry's `none` mode): Next.js keeps its own policy, which logs
    rejections and goes on serving (a late-awaited prefetch rejects harmlessly). With `strict`, any
    such rejection would end the web server once a DSN is set.

  `maxBreadcrumbs: 0`, `beforeBreadcrumb` drops all, no client reports, no server name, and every
  `dataCollection` switch off. OpenTelemetry stays ours: Sentry neither sets it up nor reads it.

- **Every event is rebuilt from an allowlist in `beforeSend`** (`scrubEvent`):
  - the event's id, time, level, platform, environment, release and SDK;
  - the message, and each exception's type, value and mechanism;
  - stack frames, as file, function, module, line, column and in-app only. A file that is a web
    address (a browser frame of an inline script names the page) keeps its origin and path only:
    no credentials, query or fragment;
  - the SDK block as the SDK sets it: the browser SDK's `sdk.settings.infer_ip = 'never'` is what
    stops Sentry storing the sender's IP address.

  Messages, values and frame names are redacted with `@workspace/logger/redact`. Error messages and
  values also lose the input values PostgreSQL puts in them, double-quoted (`"…"`) or after a key
  (`Key (name)=(…)`): names and free text the logger's rules do not know. The logs keep them. Tags are kept
  only for `service`, `tenant_id` and `request_id`, and only identifier-like values. Request data,
  user, cookies, headers, bodies, breadcrumbs, contexts, extra data, local variables and source lines
  never leave the process, whatever an SDK version adds later.

- **What is reported:**
  - services: an HTTP request that ends in a 5xx (the error handler of `@workspace/http`), with
    the request id and the tenant id. The tenant is attached only once the operation's permission
    guard has let the caller through for it, so no one can file errors under another tenant
    (`.claude/rules/security.md`). Before that point, and for operations that are only
    `authenticated` (the access service's, which check membership in their use cases), the event
    has the request id only. The logs keep the tenant the path asked for (ADR 0017). Also uncaught
    exceptions and unhandled rejections; refusals (4xx) are not reported;
  - web server: Next.js's `onRequestError`, with the error alone;
  - browser: uncaught errors and unhandled rejections of the pages.
- **Where it starts:**
  - services: in the telemetry preload (`node --import @workspace/telemetry/register`), so every
    service and the template get it without a change of their start command;
  - web server: with the web telemetry from `instrumentation.ts`, loaded unbundled like it.
    `@workspace/telemetry/web` is the web server's only way to `reportError`: a bundled copy of
    `@workspace/error-reporting/node` would be a second SDK that is never started, so its
    `reportError` would do nothing. The dependency rule `apps-report-errors-through-telemetry`
    forbids importing it from an app;
  - browser: from a client component that the layout renders only when a DSN is set. The server
    passes the configuration at run time, so no `NEXT_PUBLIC_` value is built into the bundle.

  The service tag says which process: the OpenTelemetry service name, or `web-browser`.

- **The browser's DSN.** It is in the page when reporting is on. It holds the project's public key,
  which Sentry's browser SDK sends with every event by design; it is not a session or a token.
- **CSP:** `connect-src` gets the DSN's origin when a DSN is set, and nothing else changes. Without
  a DSN the policy is as before.
- **Local scripts:**
  - `web:dev` and `web:start` pass the `SENTRY_*` values of the generated env file to the web app
    and the services. Every key is passed, empty when absent, so a value in the shell cannot turn
    reporting on unnoticed;
  - `web:e2e` starts a fake Sentry on 127.0.0.1 and points every process at it, so tests never
    report to a real project. The tests read what arrived (`E2E_SENTRY_RECEIVED_URL`). For it,
    `web-cli` waits for the tests with an async spawn instead of `spawnSync`.
- **The DSN is the user's:** they create the Sentry project and put the DSN into the env file;
  `.env.example` lists the keys empty. CI sets none, so reporting is off there.

## Consequences

- The `@sentry/*` packages are pinned at 11.29.0, in the service images too (`pnpm images:scan`).
- Sentry gets less than its UI could show: no request URL, user, breadcrumbs or source lines.
  Errors are still grouped by type and stack, and found by tenant id and request id. The request id
  also finds the request's log lines in Loki.
- Web events have no tenant or request id: the web server has no request id, and its tenant is a
  slug. A later stage may add them.
- Not reported: errors that a service catches and turns into a 4xx or a retry. That covers
  messaging handlers (they retry, then dead-letter) and the outbox relay; their logs remain.
- Source maps are not uploaded: browser stack frames point into the bundled chunks.
- Node stack frames carry absolute paths. In the images these are `/app/...`; on a developer's
  machine they include the home folder, and so the account name. They are left as they are.
- The quota: every 5xx is reported, without sampling, and the browser's public DSN lets anyone post
  events. Someone who can cause 5xx errors, or who posts to the DSN, can use up the project's quota
  and hide real errors. This is how Sentry works; the user sets rate limits and inbound filters in
  the Sentry project.
- Verified by:
  - unit tests of the configuration and the allowlist (a full event with every kind of personal
    data and secret, of which nothing comes through);
  - the real Node SDK in a child process against a fake Sentry: exactly the three tags, no user,
    extra, contexts, breadcrumbs, request or server name, redacted messages and causes, nothing
    sent without a DSN, and the process still ends on an unhandled rejection or an uncaught
    exception. The payload test fails without the allowlist (checked);
  - the process ending as before on an `AbortError` rejection (it fails without our listener,
    checked), and going on with `keep`;
  - `@workspace/http`: a 5xx is reported with tenant id and request id, a 4xx is not, and a
    tenant without a permission check is left out;
  - a service app under the real telemetry preload with a DSN: a 5xx reaches the fake Sentry with
    the service, tenant id and request id, without the request's cookie, bearer token or body, and
    traces are still exported. It fails without the preload's start call (checked). Whether pg is
    still patched with Sentry loaded is unverified: no test runs pg under the preload;
  - the web server: the real `register` and `onRequestError` with a DSN, in a child process: the
    error arrives with the service tag only, without the request's address or cookie, and an
    unhandled rejection does not end the process (that test fails with `crash`, checked);
  - the browser's configuration is absent without a DSN, and the CSP gains only the DSN's origin;
  - end to end (`e2e/error-reporting.spec.ts`): a rejection in a signed-in page, at an address
    with a query, reaches the fake Sentry with the service tag only, redacted, with
    `infer_ip: never`, without the session cookie or the page's query. The page's `connect-src`
    names the fake Sentry. That a frame's page address loses its query is shown by the unit test
    only: frames of code the test runs in a page have no address (`<anonymous>`).
- Seen in a real project (by the user, 2026-12-28): after `pnpm sentry:check` (ADR 0029) printed
  `sent` twice, the event `Error: sentry:check test event` with the tag `service=sentry-check`
  appeared in the Sentry project, 2 events. Real errors of the services and the web app have not
  been looked at there.
