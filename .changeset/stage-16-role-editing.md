---
'@workspace/access-service': minor
'@workspace/web': minor
'@workspace/ui': minor
---

Roles with several permissions, and role editing: `PUT /v1/tenants/{id}/roles/{roleId}` replaces a
tenant role's name and permissions (no escalation, compare-and-set, `access.role.changed.v1`), and
the roles list carries every permission of the catalog. The web app's roles panel offers them as
checkboxes and edits roles inline; `@workspace/ui` adds `Checkbox`.
