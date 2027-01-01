import { describe, expect, it } from 'vitest';
import { cookieNames } from '../src/server/cookies.ts';
import {
  chooseLocale,
  isLocale,
  isSidebarCollapsed,
  PREFERENCE_MAX_AGE,
  preferenceCookieNames,
  sidebarCookie,
} from '../src/lib/preferences.ts';

// The viewer's choices of this browser (docs/adr/0025): language and sidebar.

describe('the language', () => {
  it('is the one the viewer chose, over what the browser asks for', () => {
    expect(chooseLocale('de', 'en-US,en;q=0.9')).toBe('de');
    expect(chooseLocale('en', 'de-DE')).toBe('en');
    expect(chooseLocale('tr', 'de-DE')).toBe('tr');
  });

  it("is the browser's when the viewer chose none or one the app does not have", () => {
    expect(chooseLocale(undefined, 'de-DE,de;q=0.9')).toBe('de');
    expect(chooseLocale(undefined, 'tr-TR,tr;q=0.9,en;q=0.8')).toBe('tr');
    expect(chooseLocale('fr', 'de')).toBe('de');
    expect(chooseLocale('DE', null)).toBe('en');
    expect(chooseLocale(undefined, undefined)).toBe('en');
  });

  it('accepts only the configured locales', () => {
    expect(['en', 'de', 'tr'].every(isLocale)).toBe(true);
    for (const value of ['fr', '', 'en-US', undefined, 1]) expect(isLocale(value)).toBe(false);
  });
});

describe('the sidebar', () => {
  it('is open unless the viewer collapsed it', () => {
    expect(isSidebarCollapsed('collapsed')).toBe(true);
    for (const value of ['open', undefined, '', 'COLLAPSED']) {
      expect(isSidebarCollapsed(value)).toBe(false);
    }
  });

  it('is remembered in a cookie of this host only, for a year', () => {
    const name = preferenceCookieNames('north-star').sidebar;
    expect(name).toBe('__Host-north-star-sidebar');
    expect(sidebarCookie(name, true)).toBe(
      `__Host-north-star-sidebar=collapsed; Path=/; Max-Age=${String(PREFERENCE_MAX_AGE)}; SameSite=Lax; Secure`,
    );
    expect(sidebarCookie(name, false)).toMatch(/^__Host-north-star-sidebar=open; /);
    // What it writes, it reads back.
    const valueOf = (cookie: string): string | undefined => /^[^=]+=([^;]*)/.exec(cookie)?.[1];
    expect(isSidebarCollapsed(valueOf(sidebarCookie(name, true)))).toBe(true);
    expect(isSidebarCollapsed(valueOf(sidebarCookie(name, false)))).toBe(false);
    expect(PREFERENCE_MAX_AGE).toBe(31_536_000);
  });

  it('keeps the language in a cookie apart from the session', () => {
    const preferences = preferenceCookieNames('north-star');
    expect(preferences.locale).toBe('__Host-north-star-locale');
    const session = cookieNames('north-star');
    for (const name of Object.values(preferences)) {
      expect([session.session, session.login]).not.toContain(name);
    }
  });
});
