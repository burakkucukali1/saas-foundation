---
'@workspace/notification-service': patch
'@workspace/web': patch
---

After a purchase the upgrade button goes by itself. A queued email whose text changed between two attempts is sent under a new idempotency key instead of being given up (docs/adr/0070).
