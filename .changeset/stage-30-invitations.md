---
'@workspace/contracts': minor
'@workspace/tenancy-service': minor
'@workspace/notification-service': minor
'@workspace/audit-service': minor
'@workspace/web': minor
'@workspace/scripts': minor
---

Members are invited by email (docs/adr/0035). Tenancy stores invitations with only their token's
hash, counts open ones as seats of the member limit, and has the notification service email a
single-use, 7-day link through a new service-only operation. The web app gets an invite form, the
open invitations and the `/invitations/accept` page. New events `tenancy.invitation.created.v1`,
`.accepted.v1` and `.revoked.v1`, audited. Adding a member by user ID
(`POST /tenants/{id}/members`) is removed. Tenancy needs `NOTIFICATION_URL` and `INVITATION_URL`.
