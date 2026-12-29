# 0047. Test open menus and error boundaries in place, and bring the images' packages up to date

- Status: Accepted
- Date: 2026-12-29
- Amends: [0018](0018-releases-images-and-secret-sources.md), [0042](0042-public-pages-and-the-app-area.md), [0043](0043-dark-and-light-mode.md), [0046](0046-the-system-colour-scheme-without-javascript.md)
- Amended by: docs/adr/0049 (toasts are a second live page of `pnpm ui:test`)

## Context

Stages 36 to 42 left three test gaps and one image finding:

- **Open menus.** A menu's content renders only in the browser, into a portal. So the static gallery of `pnpm ui:test` could not show it, and only the web app's e2e tests checked it, with the default theme only. The fixture theme, which CI swaps in to prove that every style comes from the theme file, never reached an open menu.
- **Error boundaries.** The root `error.tsx` and the one in each frame (`(app)`, `(public)`) had no test (Stage 38). No page of the app fails on a request a test can make: the tenant page turns failed panels into messages, and a missing tenant is "not found".
- **The no-JavaScript language form in the app area.** Stage 41 tested it on the invitation page. Stage 42 tested that it is shown in the app's frame.
- **busybox.** Every image reported three HIGH findings in the base image's busybox (CVE-2026-124747, fixed in Alpine's `busybox` 1.38.0-r12). ADR 0018 expected them to go away with a newer node image.

Checked on 2026-12-29:

- `node:26.15.0-alpine` and the newest Node 26 image, `node:26.15.1-alpine` (`sha256:5f34ae84…`, Alpine 3.25.1, built 2026-12-17), both still ship `busybox` 1.38.0-r9.
- Alpine 3.25's repository has 1.38.0-r13 (`apk list -u` in the image).
- So no fixed node image exists, but a fixed Alpine package does.

The installed Next.js 16.5.3 documents, in `node_modules/next/dist/docs/app/api-reference/file-conventions/error.md`:

- that `error.js` wraps the segment's page and nested layouts, but not the `layout.js` of its own segment;
- that `retry()` (stable since 16.3) fetches and renders the boundary's children again, whereas `reset()` only renders them again without fetching. The app's boundary called `reset`, so after a failure in a server component its "Try again" button would render the same failure again.

## Decision

- **Open menus in `pnpm ui:test`.**
  - `packages/ui/test-browser/open-menu.tsx` renders a menu shaped like the app's theme and language menus (label, separator, a radio group with one choice made), held open.
  - The test bundles that file with rolldown (`rolldown` 1.4.0, a development dependency of `packages/ui`; already in the lockfile through Vite) and runs it in the page.
  - With the theme file and with the fixture theme, in light mode, dark mode and light mode on a dark system, it checks:
    - the menu's surface, text, border and corners;
    - the label's type;
    - the separator's colour;
    - the chosen item's `aria-checked`;
    - a focused item's accent colours, and an unfocused item without them;
    - axe, once the menu is placed and has faded in.
  - Like the app's e2e test, axe leaves out `region` for the portalled menu. A menu cannot open without JavaScript, so there is no case without a class.
  - The menu's parts and their styles are a list (`MENU_PARTS`) of the gallery's `Expectation`s, with a `dark` value where a `dark:` class needs one:
    - the style test checks each part by its `data-slot`, so a listed part must be rendered;
    - the export test counts the parts;
    - the check that the fixture theme differs from the theme file covers their values too.
  - The gallery's `SHOWN_IN_THE_APP` list is gone.
  - Rejected:
    - a static render of the content outside its portal, because it would not be the component the app ships;
    - a dev server for the component tests, because it would be more moving parts for one page.
- **Error boundaries.**
  - `apps/web/test/error-boundaries.test.tsx` checks the boundaries:
    - that every directory of `src/app` with a layout (the root and each frame) has an `error.tsx`, and that each frame's is the root one;
    - each boundary rendered with the props Next.js passes, in every language: the message as an alert, the retry button, the `<noscript>` link back to the same path and query, and neither the error's message nor its digest;
    - that retrying calls Next.js's `retry`, not `reset`.
  - Next.js puts each frame's boundary inside that frame's layout (the documentation above), so the message shows in the frame.
  - The boundary now calls `retry`.
  - Rejected: an e2e test with a route that fails on purpose. Such a route would ship in the production build, or need a switch that must never be on in production.
- **The language form in the app area.** A test of its own in `e2e/layout.spec.ts` switches the language without JavaScript on a tenant page, the app's main frame, and back. The page stays the same and the frame speaks German. The invitation-page test (with its query) stays.
- **Image packages.**
  - The final stage of every service image (the six services, `examples/sample` and `tooling/service-template`) runs `apk upgrade --no-cache` before anything else.
  - The base is refreshed to `node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33` and stays pinned by digest. Node and the image's file layout come only from that digest. The operating system packages take Alpine's security fixes released after it was built.
  - The final stage is named `runtime`, and `pnpm images:scan` builds it with `--no-cache-filter runtime`. Docker keys a layer's cache on its instruction and its parent only, so a cached upgrade layer would keep old packages forever on a reused builder. The install stages stay cached.
  - apk checks every package's signature against the Alpine keys in the pinned base image. So the new outside input of the build, Alpine's repository at build time, can bring newer packages but not unsigned ones.
  - `pnpm check:workflows` (in `pnpm verify`) refuses a Dockerfile whose final stage is not named `runtime`, or is Alpine and does not first run `apk upgrade --no-cache`. So the fix cannot be dropped silently, though the gate does not fail on HIGH findings.
  - The fix is in the image, so no scan finding is ignored and the gate is unchanged. ADR 0018's gate still fails only on a CRITICAL with a fix. A HIGH finding that comes back is reported, not gated.
  - Rejected:
    - **A time-boxed scan exception (a dated `.trivyignore` entry).** It would ship a known-vulnerable busybox while a fixed one is available.
    - **Pinning `busybox=1.38.0-r13`.** Alpine removes superseded package versions from its repository, so the pinned build would break on the next busybox release.
    - **Upgrading only the three busybox packages.** The next finding in another package would need the same change again.

## Consequences

- A theme change that breaks an open menu, in either theme and in the three modes with JavaScript, fails `pnpm ui:test`. A menu part exported later goes into `MENU_PARTS` with the styles it must take.
- A new frame (a route group with its own layout) without an `error.tsx` fails the unit test. A boundary that shows the error's message or digest, or calls `reset`, fails it too.
- An error in the root layout itself is not caught by these boundaries: Next.js shows its built-in page, which only a `global-error.tsx` would replace. Tracked in [docs/future-work.md](../future-work.md) (E), to be reviewed on 2027-03-31.
- This ADR holds two test decisions and one image decision. ADR 0018 points to it for the image part.
- An image build is no longer byte-for-byte repeatable from the Dockerfile alone. Two builds a week apart can differ in their Alpine packages. A release is built once in CI and pushed by digest (ADR 0018), so what ran is still known. `pnpm images:scan` runs on every pull request and shows the packages of the build it scanned.
- Scanned on 2026-12-29 (`pnpm images:scan`): all six images on Alpine 3.25.1, with 0 CRITICAL and 0 HIGH (before: 3 HIGH each).
- Verified by:
  - `packages/ui/test-browser/theme.spec.tsx`: the open-menu tests fail when the menu's surface class changes (`bg-popover` to `bg-card`; checked);
  - `apps/web/test/error-boundaries.test.tsx`: the retry test fails with `reset` (checked);
  - `apps/web/e2e/layout.spec.ts`: the no-JavaScript language switch on a tenant page;
  - `tooling/scripts/test/check-workflows.test.ts` and `images.test.ts`: the Dockerfile rule and the scan's build arguments;
  - `pnpm images:scan`.
