---
'@workspace/contracts': minor
'@workspace/access-service': minor
'@workspace/audit-service': minor
'@workspace/web': minor
---

Role changes are audited with what changed (docs/adr/0036). The access service publishes
`access.role.changed.v2` next to `.v1`: `{ roleId, change, before?, after? }`, with the role's name
and permissions before and after, also when a role is created. Version 1 is unchanged and still
drives the decision caches. Audit records version 2 and acknowledges version 1 without recording
it, so each change is recorded once. Deleting a role is compare-and-set: 409 when it changed
meanwhile. The activity panel names role changes by the role.
