---
'@workspace/tenancy-service': minor
'@workspace/contracts': minor
'@workspace/web': minor
'@workspace/scripts': minor
---

Members who are not owners: the tenancy service adds, lists and removes members
(`/tenants/{id}/members`, guarded by `tenancy.members.read` and `tenancy.members.manage`), asks the
entitlement service for the plan's member limit, and keeps a member with roles until access has
taken them away. The web app's tenant page gets a members panel (add with a role, change the role,
remove), and the account page shows the user's ID.
