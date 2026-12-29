---
'@workspace/design-tokens': minor
'@workspace/ui': minor
'@workspace/web-core': minor
'@workspace/web': minor
---

Without JavaScript the pages follow the system's colour scheme as a whole, the theme's colours and
shadcn/ui's `dark:` styles alike, and the header hides the controls that need a script; the
sidebar stays open (docs/adr/0046). The Keycloak login page takes the dark colours on a dark
system. `Sidebar` collapses with the `hidden` class instead of the attribute. Without JavaScript
the tenant switcher shows links, `ErrorFallback` retries with a link (`retryHref`, required), and
the signed-in area says that its forms need JavaScript.
