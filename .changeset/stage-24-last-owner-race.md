---
'@workspace/access-service': minor
'@workspace/tenancy-service': minor
---

Closes the last-owner race (docs/adr/0031). Access reserves a member's removal
(`POST /v1/tenants/{id}/removals`, needs `access.assignments.manage`) and refuses roles to the
subject until the removal event; tenancy reserves before it deletes the membership.
