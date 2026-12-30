# 0042. Public pages and the signed-in app area

- Status: Accepted
- Date: 2026-12-29
- Amends: docs/adr/0025 (the page frame)
- Amended by: docs/adr/0043 (the theme menu in both headers), docs/adr/0044 (the language menu), docs/adr/0047 (the error boundaries retry with Next.js's `retry`, and are tested), docs/adr/0051 (the app area's sidebar and header)

## Context

Every page had the same frame (ADR 0025): a header with a menu button, the sidebar with the app's and the tenant's pages, and the page. The signed-out home page showed that sidebar too, with one link ("Home") and a sentence asking the visitor to sign in. A product needs a public face before sign-in: a landing page that says what the product is, with a way in.

## Decision

**Two frames, by route group.** Next.js route groups add a layout without changing a URL.

- `src/app/layout.tsx`: the document only (language, providers, error reporting).
- `src/app/(public)/layout.tsx`: the public pages.
  - A header: skip link, the product's name, links to the landing page's sections (`/#features`, `/#pricing`), the language, and a sign-in button. A signed-in viewer on a public page (a missing page) gets "Open the app" instead.
  - `_shell/public-frame.tsx` draws it, for the group's layout and for the root `not-found.tsx`.
  - A footer.
  - No sidebar and no menu button.
- `src/app/(app)/layout.tsx`: the signed-in app area. The frame of ADR 0025: header with signing out, collapsible sidebar. The pages there: `/app`, `/account`, `/t/<slug>`, `/invitations/accept`. Two cases can render it signed out, and then its header offers signing in:
  - `/invitations/accept` without a valid token, which says so before it asks for a session;
  - an error.
- An address that matches no page is public: the root `not-found.tsx` draws the public frame. A tenant the viewer may not see calls `notFound()` inside the app, so `(app)/not-found.tsx` answers in the app's frame, with the way back to `/app`. Both show the same text, which does not tell whether the tenant exists.
- Each group has an `error.tsx` that shows the root one inside its frame. (ADR 0047: retrying calls Next.js's `retry`; `test/error-boundaries.test.tsx` checks every frame.)

**The landing page** (`(public)/page.tsx`) is general and holds placeholder content only, for a product to replace. All of its text is in the message files, in every locale.

- A hero: a heading, a lead, the call to action ("Get started") and "Sign in". There is no self-registration (docs/future-work.md), so both lead to the sign-in, and then to the app's home.
- The features: six cards with lucide icons, the icon set shadcn/ui uses.
- A simple pricing section: three placeholder tiers. Their names and prices are text, not the entitlement service's plans; a note says so. A product either replaces them or reads its plans from the service.
- The footer.

**Where a signed-in user lands from "/": `/app`.**

- `/app` is the app's home: the viewer's tenants, or the form to make one (ADR 0039), and the placeholder cards.
- "/" redirects a signed-in viewer there.
- The sign-in links return there (`SIGN_IN_HREF`, `returnTo=/app`), and the sidebar's "Home" points there.
- The proxy treats `/app` as protected, like `/account` and `/t/` (`PROTECTED_PATHS`). Both live in `src/lib/navigation.ts` next to `APP_HOME`, and a unit test holds them to it.
- A login whose `returnTo` is refused still ends on "/", which then redirects to `/app`: one more hop, kept so that the login's fallback stays the same for every product.
- Signing out still ends on "/", now the landing page.

Rejected:

- one "/" for both frames (the layout would depend on the session, and the landing page would vanish on sign-in);
- sending the viewer straight to a tenant (a viewer may have several, or none and need the form).

**The language switcher stays in both headers as it is** (ADR 0040). It is the working switcher of Stage 36, not a stub. Its rebuild with shadcn/ui's components, and the theme toggle, come with the stages that make them. (The theme menu sits next to it in both headers since [0043](0043-dark-and-light-mode.md), and [0044](0044-language-menu.md) rebuilds it as a menu.)

## Consequences

- A product edits `(public)/page.tsx` and the `landing` messages for its own landing page. It adds public pages under `(public)/` and app pages under `(app)/`; the URL does not show the group.
- A bookmark of "/" for a signed-in user still works: it redirects to `/app`.
- `CardTitle` takes `asChild`, so cards inside a section can carry `h3` headings.
- `lucide-react` (1.96.0, as in `@workspace/ui`) is a dependency of the web app, for the landing page's icons.
- Verified by `apps/web/e2e/layout.spec.ts`:
  - the landing page has a header with no sidebar, its sections, the hero's links and a footer, and the section links reach their sections;
  - a missing page is public;
  - `/app` asks for a sign-in, and "/" sends a signed-in viewer to it;
  - signing out ends on the landing page;
  - the public pages fit a phone and pass axe there, in English and German;
  - a signed-in viewer on a missing page gets "Open the app";
  - the section links work from another public page;
  - `?login=failed` shows the alert.
- `tenants.spec.ts`: a tenant the viewer may not see, and one that does not exist, answer the same in the app's frame, with the way back to `/app`.
- Also verified by:
  - `self-service.spec.ts`: from the landing page's call to action through the sign-in to the form;
  - `navigation.test.ts`: "Home" leads to `/app`, the proxy protects it, and signing in returns there;
  - `messages.test.ts`: every locale has every key.
