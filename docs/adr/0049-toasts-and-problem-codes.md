# 0049. Say the result of an action in a toast, and give problems a code

- Status: Accepted
- Date: 2026-12-30
- Amends: [0006](0006-backend-core-packages.md) (a problem may carry a code), [0016](0016-frontend-foundation.md) (two hashed style texts in the policy), [0041](0041-shadcn-components-from-the-theme-file.md) (Sonner, two new colours), [0047](0047-open-menus-error-boundaries-and-current-image-packages.md) (toasts tested as a live page)

## Context

Each form of the web app showed its result in its own alert. Some actions, such as withdrawing an invitation, said nothing when they worked. Each form also mapped HTTP statuses to messages by itself, and one status can mean several things: inviting a member answers 409 for an address that is invited already, for a full plan and for the limit of the day, so the message named two causes at once.

The task asks for Sonner through shadcn/ui, success, warning and error toasts, and one typed helper that maps API errors to localized messages.

## Decision

- **Where a message goes.**
  - The result of an action is a toast.
  - What is wrong with a field's value stays at the field: an address invited already, a role name taken, a taken address name of a new tenant.
  - A panel that could not load says so in its place, because the problem stays for as long as the panel is empty.
  - Accepting an invitation keeps its error on the page, which holds nothing else.
- **One helper**, `useToasts()` in `apps/web/src/app/_shell/use-toasts.ts`: `success` and `failure(error, what, own?)`. `failure` finds the reason (`src/lib/failure.ts`) from the problem's code, else from the status, else it is "no connection", and shows "what did not happen, and why". A feature can say a reason in its own words through `own`. A limit is a warning; every other failure is an error.
- **Problems get an optional `code`** in `@workspace/http`: `already-invited`, `daily-limit`, `plan-limit`, `slug-taken` and `has-tenant` in the tenancy service, `last-owner` and `name-taken` in the access service. A conflict that is only a race has none, and reads "it was changed meanwhile". A code is part of the service's API: it is added when a client has to tell two problems with one status apart, and never changed. The web app's server passes the code to the browser, and still no title or detail of the service. An unknown code falls back to the status, so services and web app can be released in any order.
- **Sonner without its own styles.** `Toaster` in `packages/ui` runs Sonner `unstyled` with token classes, so `tokens.json` stays the only source, for both modes. shadcn's version takes the mode from next-themes and colours from an inline `style`; neither is needed. `success` and `warning` are new colours in the theme file, because a toast's kind must show in its icon; the icon comes with text that says the same.
- **Toasts close by themselves after six seconds**, not while the pointer is on them, and have a close button. Alt+T moves the focus to them and makes them wait; the name of their region says so. Focus that arrives by Tab alone does not make them wait: Sonner has no option for it.
- **Sonner's stylesheet is allowed by its hash.** Sonner adds one fixed `<style>` element when it loads and has no way to give it the request's nonce. `style-src` names the SHA-256 of that text, and that of an empty element, because Sonner adds the element before its text and the browser checks both. An empty element styles nothing. A unit test computes the hashes from the installed package, so an update that changes the text fails there and not in a browser.

Rejected:

- **`style-src 'unsafe-inline'`.** It would allow every injected style element.
- **Matching on the problem's `detail`.** It is English text for people, and a changed sentence would break the app.
- **A new status per problem.** The statuses are right; there are more problems than statuses.
- **Toasts for everything.** A message about a field that disappears after six seconds leaves the reader with a refused form and no reason.

## Consequences

- A new action calls `useToasts()` and needs its messages in every locale. A new code needs an entry in `failure.ts` and its words in `errors.reasons`. The published API gives the shape of a code, not the codes of each operation; the services' HTTP tests hold those.
- An error toast disappears like any other. The state it is about stays visible: the form keeps its values, and the lists are read again after a refusal too.
- Toasts need JavaScript, like the forms whose results they show.
- `pnpm ui:test` has a second live page, `test-browser/toasts.tsx`, beside the open menu. A part that renders only in the browser goes into a page like these two.
- Verified by `apps/web/test/failure.test.ts`, `use-toasts.test.tsx`, `route-responses.test.ts` and `csp-toasts.test.ts`, `services/tenancy/test/` and `services/access/test/http.test.ts`, `packages/ui/test-browser/theme.spec.tsx` (styles and axe with both themes, light and dark), and `apps/web/e2e/toasts.spec.ts` (closing in three ways, the production policy, German at 360 px in both modes).
