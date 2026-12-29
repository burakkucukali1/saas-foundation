---
'@workspace/web': minor
---

Switching the language returns to the same page with its query string, so an invitation link keeps
its token (docs/adr/0045). The return path after login or a switch accepts only same-origin relative
paths: control characters and dot segments that lead to another host now return home.
