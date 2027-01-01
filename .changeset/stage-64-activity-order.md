---
'@workspace/audit-service': minor
---

Audit records, and so the activity page, come in the order their events happened, not in the order they were recorded (docs/adr/0063). A cursor made before is refused with a 400.
