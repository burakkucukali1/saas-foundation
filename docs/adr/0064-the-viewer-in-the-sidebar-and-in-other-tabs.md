# 0064. Give the sidebar the viewer's permissions with the page, and start afresh for another viewer

- Status: Accepted
- Date: 2027-01-02
- Amends: [0062](0062-members-roles-and-activity-in-the-sidebar.md) (how the sidebar learns the permissions; its first two consequences)

## Context

Two things were deferred in Stage 63. The sidebar asked for the viewer's permissions from the browser only, so without JavaScript it never had the link to Activity. And what the browser had learned belonged to a workspace, not to a user: when someone else signed in in another tab, a tab left open kept the first user's links for up to five minutes, and their name and workspaces until the next full load.

## Decision

**The permissions for the workspace shown come with the page.** The app's layout asks the access service for them and hands them to the sidebar, where they are the first answer of its query.

- A layout of Next.js does not learn the path. The proxy names it in the request header `x-pathname`, over whatever the client sent. The proxy skips prefetches, where the header is the client's word; so it only picks one of the viewer's own workspaces (`navigationOf`), and never decides who may see what.
- The layout waits two seconds at most, as for the name in the header. After a failure or a longer wait the browser asks, as before.
- The answer keeps its age, so the browser takes it for current for five minutes, however long the layout stays.
- Moving to another workspace still asks from the browser, as the layout stays. Without JavaScript every move is a full load, so the links are always right there.

**A tab that hears of another user loads again.** Every signed-in page tells the browser's other tabs whose it is once its script runs (`ViewerWatch`, a `BroadcastChannel`). One that belongs to someone else reloads, so its sidebar, header and query client start empty and hold only what the new user may see. So does a page the browser kept for its back button, and one whose own refresh brings another user: they may have missed the news.

Rejected:

- Showing Activity to everyone inside `<noscript>`: the links hide what a person may not use ([0058](0058-pages-for-members-roles-and-activity-and-one-gate.md)).
- The user in the keys of the queries: the layout that knows the user stays in the open tab, so the keys would stay the first user's too, and so would the name in the header.
- Asking the server who is signed in whenever a tab gets the focus: a request each time, for something the other tab already knows.

## Consequences

- With every full load the server asks the access service instead of the browser, in the time of the page. On the members, roles and activity pages it is the request they make anyway.
- For who may read the activity, the link is there from the start.
- Text typed into a form of the open tab is lost when someone else signs in. Sending it would have been in the other user's name.
- Signing out alone reloads nothing: the open tab keeps what it shows, and its next request is refused. The same holds until a page of the new user has loaded with JavaScript, which the sign-in leads to. Either way the services check whoever is signed in.
- The channel carries the user's Keycloak id, which the app's pages contain already. Only pages of the same origin can hear it.
- Tests: `apps/web/test/proxy.test.ts` (the header), `viewer-watch.test.ts` (when a tab loads again), `app-layout.test.tsx` and `shell.test.tsx` (the link in the first HTML, for whoever may read it), `members-data.test.ts` (failure and wait); in the browser `layout.spec.ts` (without JavaScript), `members.spec.ts` (a member without the permission) and `shell.spec.ts` (another user in another tab).
