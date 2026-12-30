// Infrastructure: members' names and addresses from Keycloak's Admin REST API (docs/adr/0052). The
// service asks as the client `directory-service`, whose account may view users and nothing else,
// so the token this service shows other services never carries that right. Nothing is stored: a
// short cache in memory keeps the list quick, and Keycloak down only costs the names.
import { adminBaseUrl, type ServiceTokens } from '@workspace/auth';
import type { Logger } from '@workspace/logger';
import { z } from 'zod';
import type { MemberDirectory, MemberProfile } from '../application/members.ts';
import { plainText } from '../domain/text.ts';

/** All lookups of one list together: the list waits no longer for names. */
export const DIRECTORY_BUDGET_MS = 2000;
/** The most users asked about for one list; the ones after them follow on a later request. */
export const DIRECTORY_LOOKUPS = 200;
const PARALLEL = 8;
/** How long an answer is kept: a changed name shows up after this. */
export const DIRECTORY_CACHE_MS = 60_000;
export const DIRECTORY_CACHE_ENTRIES = 5000;
/** After a failure nobody waits for Keycloak again for this long: lists go out without names. */
export const DIRECTORY_PAUSE_MS = 10_000;
const NAME_MAX = 200;
const EMAIL_MAX = 254;

/** The parts of Keycloak's user this service reads; the rest is dropped here. */
const keycloakUser = z.object({
  firstName: z.string().nullish(),
  lastName: z.string().nullish(),
  email: z.string().max(EMAIL_MAX).nullish(),
  emailVerified: z.boolean().nullish(),
});

/** What went wrong, in words of this file: another error's message may quote Keycloak's answer. */
class DirectoryError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'DirectoryError';
  }
}

function profileOf(user: z.infer<typeof keycloakUser>): MemberProfile {
  const name = plainText(`${user.firstName ?? ''} ${user.lastName ?? ''}`, NAME_MAX);
  // Only an address the user proved to have: any other could be someone else's.
  const email = user.emailVerified === true ? plainText(user.email ?? '', EMAIL_MAX) : '';
  return { ...(name === '' ? {} : { name }), ...(email === '' ? {} : { email }) };
}

const errorName = (error: unknown): string => (error instanceof Error ? error.name : 'unknown');

export interface MemberDirectoryOptions {
  readonly issuer: string;
  /** Access tokens of the client `directory-service`. */
  readonly tokens: ServiceTokens;
  readonly logger: Logger;
  /** For tests. */
  readonly fetch?: typeof fetch;
  /** For tests. */
  readonly now?: () => number;
  /** For tests. */
  readonly budgetMs?: number;
}

export function keycloakMemberDirectory(options: MemberDirectoryOptions): MemberDirectory {
  const base = adminBaseUrl(options.issuer);
  const send = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const budgetMs = options.budgetMs ?? DIRECTORY_BUDGET_MS;
  const cache = new Map<string, { readonly profile: MemberProfile; readonly until: number }>();

  let pausedUntil = 0;

  function remember(subject: string, profile: MemberProfile): void {
    // Oldest answers first in a Map's order: they go when it is full.
    cache.delete(subject);
    for (const oldest of cache.keys()) {
      if (cache.size < DIRECTORY_CACHE_ENTRIES) break;
      cache.delete(oldest);
    }
    cache.set(subject, { profile, until: now() + DIRECTORY_CACHE_MS });
  }

  /** One user; an empty profile for one Keycloak does not have or describes in another form. */
  async function lookUp(
    subject: string,
    token: string,
    signal: AbortSignal,
  ): Promise<MemberProfile> {
    const response = await send(`${base}/users/${encodeURIComponent(subject)}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      signal,
      redirect: 'error',
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404) return {};
      throw new DirectoryError(`status ${String(response.status)}`);
    }
    const user = keycloakUser.safeParse(await response.json());
    return user.success ? profileOf(user.data) : {};
  }

  /** Asks for every subject, a few at a time, until one lookup fails or the time is up. */
  async function lookUpAll(
    subjects: readonly string[],
    signal: AbortSignal,
    found: Map<string, MemberProfile>,
  ): Promise<void> {
    const token = await options.tokens.token();
    const waiting = [...subjects];
    const worker = async (): Promise<void> => {
      for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
        signal.throwIfAborted();
        const subject = next;
        const profile = await lookUp(subject, token, signal).catch((error: unknown) => {
          // The others would fail too, and each would wait.
          waiting.length = 0;
          throw error;
        });
        remember(subject, profile);
        found.set(subject, profile);
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
  }

  return {
    async profilesOf(subjects) {
      const found = new Map<string, MemberProfile>();
      const missing: string[] = [];
      for (const subject of subjects) {
        const cached = cache.get(subject);
        if (cached !== undefined && cached.until > now()) found.set(subject, cached.profile);
        else missing.push(subject);
      }
      if (missing.length === 0 || now() < pausedUntil) return found;
      const signal = AbortSignal.timeout(budgetMs);
      const timeUp = new Promise<never>((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          reject(new DirectoryError('time is up'));
        });
      });
      try {
        await Promise.race([lookUpAll(missing.slice(0, DIRECTORY_LOOKUPS), signal, found), timeUp]);
      } catch (error) {
        pausedUntil = now() + DIRECTORY_PAUSE_MS;
        // Never the user or the URL: only what went wrong, and how many names are missing.
        options.logger.warn(
          {
            reason: error instanceof DirectoryError ? error.message : errorName(error),
            missing: subjects.length - found.size,
          },
          'members listed without some names: the directory gave no answer',
        );
      }
      return found;
    },
  };
}

/** Without the directory client (DIRECTORY_CLIENT_SECRET): members are listed by their ids. */
export const noMemberDirectory: MemberDirectory = {
  profilesOf: () => Promise.resolve(new Map()),
};
