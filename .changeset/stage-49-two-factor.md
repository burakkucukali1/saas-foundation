---
'@workspace/design-tokens': minor
'@workspace/notification-service': minor
'@workspace/testing': minor
'@workspace/ui': patch
'@workspace/web': minor
---

Two-factor authentication with an authenticator app and recovery codes (docs/adr/0053). Users set it up on
Keycloak's pages, in the app's theme, and see and turn it off on the security page. The notification service
emails them about each change, which it reads from Keycloak's events: its client `notification-service` needs
the new right `view-events`, and there is a new optional setting, `ACCOUNT_CHANGES_INTERVAL_MS`. The realm
needs new settings; local realms get all of it from `pnpm infra:up`. Failed sign-ins now lock an account after
10 attempts instead of 30. A dialog opened again while it was still closing can be used now.
