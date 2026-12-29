# 0045. The language switch returns with the query string, to same-origin paths only

- Status: Accepted
- Date: 2026-12-29
- Amends: docs/adr/0040 (what the form sends back), docs/adr/0044 (the deferred query string)

## Context

The language switcher sent only the path back to `POST /preferences/locale` (ADR 0040, 0044). A viewer who switched the language on an invitation link (`/invitations/accept?token=…`, ADR 0035) came back without the token, and the page said the link held no invitation. Keeping the query means the redirect carries values that can be secret, so the return path must be a path of this site and nothing else: no open redirect, no header injection, no tricks with schemes, slashes or control characters.

`safeReturnTo` (`apps/web/src/server/cookies.ts`) already guarded the login's `returnTo` and the switch's. It refused values that did not start with one `/`, but passed some that a URL parser turns into another host, for example `/\t/evil.example` (the parser drops the tab and reads `//evil.example`) and `/.//evil.example` (the dot segment leaves `//evil.example` as the path, which a later resolution reads as a host).

## Decision

- **The switcher sends the path and the query.** Both forms, the menu's hidden one and the `<noscript>` one, put `pathname` plus `?query` (from `useSearchParams`) in `returnTo`. The fragment is not sent: the browser keeps it on its own.
- **`safeReturnTo` accepts only a same-origin relative path**, and returns `/` for everything else:
  - it starts with one `/`, has no second `/` right after it, and no backslash (protocol-relative URLs, `/\host`);
  - it has no control characters (U+0000–U+001F, U+007F), which URL parsers drop or which would split a header;
  - resolved against a base no request has (`http://return-to.invalid`), it keeps that origin and its path does not start with `//`.
- **It returns the resolved form** (path, query, fragment), so the value the route redirects to is the value that was checked. Percent-encoded characters stay encoded, so `%0d%0a` in a query reaches the `Location` header as text, never as a line break.
- **One function for both callers.** The login's `returnTo` (`auth-service.ts`) gets the same hardening.
- **The token stays out of other places.**
  - The invitation page keeps `referrer: no-referrer` (ADR 0035), so the form's POST and the redirect send no Referer with the token.
  - The token travels in the POST body and in a same-origin `Location`; the route answers `cache-control: no-store`, request bodies are not logged, and span names carry no query (ADR 0017).

Rejected:

- An allowlist of paths that may keep their query. Every page would need an entry, and a page that forgets loses its state; the origin check is what makes a redirect safe.
- Keeping the query in a cookie or on the client and restoring it after the reload. More state for the same result, and it would not work without JavaScript.

## Consequences

- Switching the language on any page keeps its query string; an invitation link keeps its token.
- A `returnTo` that is not a path of this site sends the viewer home, for the language switch and for login alike.
- Verified by:
  - `apps/web/test/cookies.test.ts`: paths with queries and fragments pass in their resolved form; other schemes, protocol-relative URLs, backslashes, tabs, line breaks, NUL and DEL, and dot segments that lead to `//` return `/`;
  - `apps/web/e2e/language.spec.ts`: switching on a public page with a query and on an invitation link keeps the URL, token included;
  - `apps/web/e2e/layout.spec.ts`: the route answers the attack cases with `/`, keeps an encoded line break encoded in `Location` with no other header carrying it, and keeps a query and fragment.
