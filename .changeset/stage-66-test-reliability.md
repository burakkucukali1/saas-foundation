---
'@workspace/tenancy-service': patch
'@workspace/notification-service': patch
---

When provisioning a tenant fails and the rollback fails too, `pnpm cli tenant create` says so and names both errors, instead of claiming that it was rolled back. The notification service refuses a blank workspace name (400).
