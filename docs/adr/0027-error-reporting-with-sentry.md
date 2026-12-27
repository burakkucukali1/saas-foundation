# 0027. Report errors to Sentry, off without a DSN, with events built from an allowlist

- Status: Accepted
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
  - the index (no SDK): the configuration and the event allowlist;
  - `./node`, for services and the web server: `startErrorReporting(service)`,
    `reportError(error, { tenantId, requestId })` and `flushErrorReporting()`;
  - `./browser`, for the pages: `startBrowserErrorReporting(config, service)`.

  Node and browser are two implementations of the same options.

- **Configuration:** `SENTRY_DSN`, `SENTRY_ENVIRONMENT` (default `local`) and `SENTRY_RELEASE`
  (optional), parsed with Zod; an empty value counts as unset.
  - Without a DSN nothing is started, `reportError` returns at once, and the page loads no SDK.
  - A malformed value stops the process, naming the variable and never its value.
  - Plain `http` is accepted only to this machine (the fake Sentry of the tests).
- **Errors only.** No tracing options, `defaultIntegrations: false`, and only these integrations:
  - Node: uncaught exceptions; unhandled rejections in `strict` mode (raised as uncaught exceptions,
    so a process still ends as Node ends it without a listener); linked errors (`cause`);
  - browser: the global handlers (`onerror`, `onunhandledrejection`); linked errors.

  `maxBreadcrumbs: 0`, `beforeBreadcrumb` drops all, no client reports, no server name, and every
  `dataCollection` switch off. OpenTelemetry stays ours: Sentry neither sets it up nor reads it.

- **Every event is rebuilt from an allowlist in `beforeSend`** (`scrubEvent`):
  - the event's id, time, level, platform, environment, release and SDK;
  - the message, and each exception's type, value and mechanism;
  - stack frames, as file, function, module, line, column and in-app only.

  Messages, values and frame names are redacted with `@workspace/logger/redact`. Tags are kept
  only for `service`, `tenant_id` and `request_id`, and only identifier-like values. Request data,
  user, cookies, headers, bodies, breadcrumbs, contexts, extra data, local variables and source lines
  never leave the process, whatever an SDK version adds later.

- **What is reported:**
  - services: an HTTP request that ends in a 5xx (the error handler of `@workspace/http`), with
    the request id and the tenant the path asked for, as the logs carry it; uncaught exceptions
    and unhandled rejections; refusals (4xx) are not reported;
  - web server: Next.js's `onRequestError`, with the error alone;
  - browser: uncaught errors and unhandled rejections of the pages.
- **Where it starts:**
  - services: in the telemetry preload (`node --import @workspace/telemetry/register`), so every
    service and the template get it without a change of their start command;
  - web server: with the web telemetry from `instrumentation.ts`, loaded unbundled like it;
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
- Verified by:
  - unit tests of the configuration and the allowlist (a full event with every kind of personal
    data and secret, of which nothing comes through);
  - the real Node SDK in a child process against a fake Sentry: exactly the three tags, no user,
    extra, contexts, breadcrumbs, request or server name, redacted messages and causes, nothing
    sent without a DSN, and the process still ends on an unhandled rejection or an uncaught
    exception. The payload test fails without the allowlist (checked);
  - `@workspace/http`: a 5xx is reported with tenant id and request id, a 4xx is not;
  - the web app: `onRequestError` reports the error alone, and the CSP gains only the DSN's
    origin;
  - end to end (`e2e/error-reporting.spec.ts`): a rejection in a signed-in page reaches the fake
    Sentry with the service tag only, redacted, without the session cookie or the page address.
    The page's `connect-src` names the fake Sentry.
