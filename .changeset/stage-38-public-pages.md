---
'@workspace/web': minor
'@workspace/ui': minor
---

Public pages have a header of their own, without the sidebar, and `/` is a general SaaS landing page
with placeholder content (docs/adr/0042). The signed-in app's home moved to `/app`, where "/" sends a
signed-in user. `CardTitle` takes `asChild`.
