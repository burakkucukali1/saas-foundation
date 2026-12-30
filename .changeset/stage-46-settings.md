---
'@workspace/notification-service': minor
'@workspace/testing': minor
'@workspace/ui': minor
'@workspace/web': minor
---

A settings area with its own sidebar (docs/adr/0050): General, Profile, Security and Danger zone, of a
tenant and of the account. Users change their name, which Keycloak keeps, and have the password email
sent to themselves; ending the subscription asks for confirmation. The notification service has the
new operation `POST /me/password-reset-emails` and a new **required** setting, `SERVICE_CLIENT_SECRET`:
the secret of the new Keycloak client `notification-service`. Existing realms get the client, the user
profile and the account roles from `pnpm env:init` and `pnpm infra:up`; elsewhere, create them as in
the realm file before the new version starts.
