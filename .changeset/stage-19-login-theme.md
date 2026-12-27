---
'@workspace/web': minor
'@workspace/design-tokens': minor
'@workspace/testing': minor
'@workspace/scripts': minor
---

Keycloak's login page in the app's look: a login theme `app` that extends `keycloak.v2` with a
stylesheet generated from the theme file (`keycloakLoginCss`, `pnpm keycloak:theme`), a logo
area, and English and German. The BFF passes the app's language as `ui_locales`; the test
Keycloak copies the theme; `pnpm infra:up` applies the realm file's theme and language settings to
an existing local realm.
