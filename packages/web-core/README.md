# @workspace/web-core

The shared core of the web app (docs/adr/0016).

- `createApiClient({ baseUrl, headers?, fetch?, timeoutMs? })`: `get(path, schema)` and `request(method, path, { body, schema })`. Every 2xx body is parsed with Zod (a mismatch is `ApiError` 502); an error status is an `ApiError` with the problem body it could parse. No redirects, 10 s timeout. Build paths with `apiPath`, which encodes each value as one segment.
- `makeQueryClient()` / `getQueryClient()`: TanStack Query, a new client per server request and one in the browser; no retries on 4xx. `QueryProvider` (`@workspace/web-core/query-provider`) for the root layout.
- `negotiateLocale(acceptLanguage, locales, default)`, `messageKeys`, `keyDifferences`: next-intl without locale routing, and the locale key parity test.
- `TenantSwitcher` (`@workspace/web-core/tenant-switcher`): navigates to `<basePath>/<slug>`; its label is for screen readers only, as it stands under the workspace's name. It grants nothing: the server resolves the tenant and checks the membership on every request. Without JavaScript its select is hidden and the tenants are links (docs/adr/0046).
- `ErrorFallback` (`@workspace/web-core/error-fallback`): what an `error.tsx` shows; never the error's message. `retryHref` is the page to load again without JavaScript, where the retry button is hidden (docs/adr/0046).
