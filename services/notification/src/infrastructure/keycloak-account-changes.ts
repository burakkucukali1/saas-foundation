// Infrastructure: changes of users' second factors, and where to tell them, from Keycloak's Admin REST
// API (docs/adr/0053). The service asks as its own client, `notification-service`, whose account may
// read events (`view-events`) and users. Keycloak keeps the realm's events for `eventsExpiration`.
import { adminBaseUrl, type ServiceTokens } from '@workspace/auth';
import { z } from 'zod';
import type { AccountChanges, AccountContacts } from '../application/security-notices.ts';
import { LOCALES } from '../domain/notification.ts';
import type { AccountChange } from '../domain/security-notice.ts';

const TIMEOUT_MS = 10_000;
export const EVENTS_PAGE = 100;
/** The most pages one round reads; the rest follows in the next. */
export const EVENTS_PAGES = 10;

/** Keycloak refused or failed. Its own words are left out: they can name the user. */
export class KeycloakReadError extends Error {
  constructor(status: number) {
    super(`Keycloak answered with status ${String(status)}`);
    this.name = `KeycloakReadError (${String(status)})`;
  }
}

/** The parts of an event this service reads; the user's IP address is dropped here. */
const event = z.object({
  // As PostgreSQL returns it, which the application compares it with.
  id: z.uuid().toLowerCase(),
  time: z.number().int().positive(),
  type: z.enum(['UPDATE_CREDENTIAL', 'REMOVE_CREDENTIAL']),
  userId: z.string().min(1).max(255),
  details: z.object({
    credential_type: z.string(),
    /** The same for everything a user does in one session at Keycloak. */
    code_id: z.string().optional(),
  }),
});

const FACTORS: Readonly<Record<string, AccountChange['factor'] | undefined>> = {
  otp: 'authenticator',
  'recovery-authn-codes': 'recovery-codes',
};

/** The change an event is about; undefined for another credential (a password) or another form. */
function changeOf(value: unknown): AccountChange | undefined {
  const parsed = event.safeParse(value);
  if (!parsed.success) return undefined;
  const { id, time, type, userId, details } = parsed.data;
  const factor = FACTORS[details.credential_type];
  if (factor === undefined) return undefined;
  return {
    id,
    subject: userId,
    at: new Date(time),
    change: type === 'UPDATE_CREDENTIAL' ? 'set' : 'removed',
    factor,
    ...(details.code_id === undefined ? {} : { session: details.code_id }),
  };
}

/** When any event happened, also one this service does not use: reading goes on from there. */
function timeOf(value: unknown): Date | undefined {
  const parsed = event.pick({ time: true }).safeParse(value);
  return parsed.success ? new Date(parsed.data.time) : undefined;
}

/** What the table of queued emails takes; a user with another address counts as one without. */
const ADDRESS = /^[^@\s]+@[^@\s]+$/;
const ADDRESS_MAX = 254;

const user = z.object({
  email: z.string().nullish(),
  emailVerified: z.boolean().nullish(),
  attributes: z.object({ locale: z.array(z.string()).nullish() }).nullish(),
});

export interface KeycloakAccountOptions {
  readonly issuer: string;
  readonly tokens: ServiceTokens;
  /** For tests. */
  readonly fetch?: typeof fetch;
}

function reader(
  options: KeycloakAccountOptions,
): (path: string) => Promise<{ readonly status: number; readonly body: unknown }> {
  const base = adminBaseUrl(options.issuer);
  const send = options.fetch ?? fetch;
  return async (path) => {
    const token = await options.tokens.token();
    const response = await send(`${base}${path}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: 'error',
    });
    if (response.ok) return { status: response.status, body: await response.json() };
    await response.body?.cancel();
    return { status: response.status, body: undefined };
  };
}

export function keycloakAccountChanges(options: KeycloakAccountOptions): AccountChanges {
  const read = reader(options);
  return {
    async since(from) {
      const changes: AccountChange[] = [];
      let last: Date | undefined;
      for (let page = 0; page < EVENTS_PAGES; page += 1) {
        const query = new URLSearchParams([
          ['type', 'UPDATE_CREDENTIAL'],
          ['type', 'REMOVE_CREDENTIAL'],
          ['dateFrom', String(from.getTime())],
          ['direction', 'asc'],
          ['first', String(page * EVENTS_PAGE)],
          ['max', String(EVENTS_PAGE)],
        ]);
        const { status, body } = await read(`/events?${query.toString()}`);
        if (status !== 200) throw new KeycloakReadError(status);
        const events = z.array(z.unknown()).parse(body);
        for (const each of events) {
          const change = changeOf(each);
          if (change !== undefined) changes.push(change);
        }
        if (events.length < EVENTS_PAGE) return { changes };
        last = timeOf(events.at(-1));
      }
      return { changes, ...(last === undefined ? {} : { next: last }) };
    },
  };
}

export function keycloakAccountContacts(options: KeycloakAccountOptions): AccountContacts {
  const read = reader(options);
  return {
    async contactOf(subject) {
      const { status, body } = await read(`/users/${encodeURIComponent(subject)}`);
      if (status === 404) return undefined;
      if (status !== 200) throw new KeycloakReadError(status);
      const { email, emailVerified, attributes } = user.parse(body);
      if (emailVerified !== true || email === undefined || email === null) return undefined;
      if (email.length > ADDRESS_MAX || !ADDRESS.test(email)) return undefined;
      const wanted = attributes?.locale?.[0];
      return { address: email, locale: LOCALES.find((locale) => locale === wanted) ?? 'en' };
    },
  };
}
