---
'@workspace/notification-service': minor
'@workspace/auth': minor
'@workspace/contracts': minor
'@workspace/web-core': minor
'@workspace/testing': minor
'@workspace/web': minor
---

Notifications: the tenant's notifications from the entitlement service's events, on the tenant page
and by email to members who ask, at their verified address, with delivery state and retries.
`@workspace/auth` exposes the verified email, `@workspace/web-core` sends PUT, and
`@workspace/testing` starts Mailpit.
