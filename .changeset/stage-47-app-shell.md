---
'@workspace/billing-service': minor
'@workspace/ui': minor
'@workspace/web': minor
'@workspace/web-core': minor
---

A new frame for the signed-in app (docs/adr/0051): shadcn/ui's sidebar with the workspace, icons, groups,
a collapsed view with tooltips and a sheet on phones; a header with the page's title, flags in the
language menu and a user menu; pages for projects (empty, for the product to fill) and billing; an
upgrade button when there is a plan to buy. `@workspace/ui` no longer exports its own `SidebarHeading`
and `NavLink`, and `Sidebar` is shadcn/ui's. The billing service accepts `/t/<slug>/billing` as a return
path too: update it before the web app.
