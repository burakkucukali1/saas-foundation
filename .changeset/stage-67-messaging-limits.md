---
'@workspace/messaging': minor
'@workspace/access-service': minor
'@workspace/audit-service': minor
'@workspace/billing-service': minor
'@workspace/entitlement-service': minor
'@workspace/notification-service': minor
'@workspace/tenancy-service': minor
---

The inbox keeps the type of each message next to its id, so no service can make another's event count as a duplicate, and RabbitMQ refuses messages over 72 KiB (docs/adr/0065). Each service has a migration.
