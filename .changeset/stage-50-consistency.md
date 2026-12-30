---
'@workspace/notification-service': patch
'@workspace/ui': minor
'@workspace/web': minor
---

One look for every page of the app (docs/adr/0054): a shared page header, form fields from shadcn/ui's
`Field`, one style for role and status badges, and one empty state. The app and its emails say
"workspace" instead of "tenant"; code, APIs and events do not change. Deleting a role asks first.
