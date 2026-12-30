# 0044. The language switcher is a menu

- Status: Accepted
- Date: 2026-12-29
- Amends: docs/adr/0040 (how the switcher looks and is used; the form and the local origin stay), docs/adr/0041 (the language switcher's NativeSelect), docs/adr/0042 (the headers)
- Amended by: docs/adr/0045 (the switcher keeps the query string), docs/adr/0046 (without JavaScript the menu's button is not shown), docs/adr/0051 (flags and the short code, as decoration beside the names)

## Context

The header's language switcher was a native select with a "Change language" button (ADR 0025, 0040). With shadcn/ui's components (ADR 0041) and the theme menu next to it (ADR 0043), it should be a shadcn menu too: a button with a language icon that shows the current language, in both layouts. It must stay keyboard and screen-reader accessible and keep Stage 36's fix: picking applies the language, through the form and the cookie.

## Decision

**A shadcn/ui DropdownMenu** (`_shell/language-switcher.tsx`), in the header of both layouts:

- **The button:** a ghost button with lucide's `Languages` icon (hidden from screen readers) and the current language's name, written in that language. Its name for screen readers is "Language: English" ("Sprache: Deutsch"), from a visually hidden prefix, so the visible text is part of it.
- **No flags.** A flag stands for a country, not a language. (Since ADR 0051 the menu shows flags, as decoration only.)
- **The menu:** a label and a radio group with the locales of `LOCALES`, each named in itself (`locales.<code>`) and marked with its `lang`. Screen readers hear which one is chosen (`menuitemradio`, `aria-checked`).
- **Picking applies it, as in ADR 0040.** The menu fills and submits a hidden plain form to `POST /preferences/locale`. That route is unchanged: Origin check, form body, the `__Host-` cookie, and a 303 back to this page. The server then renders the page in the new language, and Keycloak gets it as `ui_locales`. Picking the language that is already on sends nothing.
- **The keyboard:** Radix's menu.
  - Enter or Space opens it on the first language.
  - The arrow keys move without applying anything, so ADR 0040's rule holds on every platform: the macOS case of the native select is gone.
  - Enter picks, Escape closes, and focus returns to the button.
- **`data-ready` moves to the menu button** (it was on the select, ADR 0040). It says React has attached the handlers, and the e2e tests wait for it.
- **`modal={false}`, as for the theme menu.** A modal menu's scroll lock adds a style element that the CSP refuses.
- **Without JavaScript the menu cannot open.** The previous form (shadcn's NativeSelect and the "Change language" button) is inside `<noscript>`, so such browsers still switch.
- **The local origin stays** (ADR 0040): `127.0.0.1` redirects to `localhost`.

Rejected:

- shadcn's Select (a Radix listbox). It is a form field, not an action, and a listbox commits its value on every arrow key unless it is opened first.
- Keeping the native select. The task asks for a shadcn menu with the current language's name.
- Switching on the client with `router.refresh()`. The form already sets the cookie on the server, works without JavaScript, and reloads the page and its metadata in the new language.

## Consequences

- A new locale appears in the menu by itself: from `LOCALES`, with its name in `locales.<code>` in every message file. `messages.test.ts` refuses a missing key.
- Without JavaScript the menu's button does nothing, next to the working `<noscript>` form. The same holds for the theme menu (ADR 0043). (Since ADR 0046 neither button is shown without JavaScript.)
- The switcher still sends only the path back, not the query. An invitation link loses its token when the viewer switches the language on it (deferred since Stage 36; done in ADR 0045).
- Verified by:
  - `apps/web/e2e/language.spec.ts`:
    - picking alone changes the text of a public page, survives a reload, is followed by Keycloak's login page, and changes the app area back;
    - the button's name and the menu's radios, `lang` and choice; no images; axe on the open menu;
    - from the keyboard: opening, moving and Escape send nothing, and Enter applies;
    - picking the current language sends nothing;
    - `127.0.0.1` redirects, and switching works there;
  - `layout.spec.ts`: the `<noscript>` form switches the language and back without JavaScript, and the landing page's button shows the current language;
  - `login-theme.spec.ts`: Keycloak follows a language picked in the menu.
