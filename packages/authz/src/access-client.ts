import {
  decisionPath,
  decisionResponse,
  subjectSchema,
  type ResourceRef,
} from '@workspace/contracts';

// The client of the access service's decision API (docs/adr/0013). Decisions are cached briefly,
// allowed and denied alike, per tenant, subject, permission and resource. The access service's
// events make every instance forget the affected entries within seconds (invalidation.ts); the
// time to live bounds how long a decision can outlast a lost event.

export interface AccessClientOptions {
  /** The access service, such as `http://access:3000`. Requests carry the caller's token. */
  readonly baseUrl: string;
  /** How long a decision is reused; 30 seconds by default. */
  readonly cacheTtlMs?: number;
  /** The most decisions kept; the oldest go first. 10 000 by default. */
  readonly maxEntries?: number;
  /** How long to wait for the access service; 2 seconds by default. */
  readonly timeoutMs?: number;
  /** For tests. */
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

/** One question to the access service: may this caller do this, in this tenant, on this resource? */
export interface AccessCheck {
  /** The caller's access token, already verified by this service; forwarded as it is. */
  readonly token: string;
  /** The verified token's subject: the cache key, so that one user's answer never serves another. */
  readonly subject: string;
  readonly tenantId: string;
  readonly permission: string;
  readonly resource?: ResourceRef;
}

export interface AccessClient {
  /** The decision; throws AccessUnavailableError when the access service gives none. */
  isAllowed(check: AccessCheck): Promise<boolean>;
  /** Forgets the decisions of one subject in one tenant. */
  forgetSubject(tenantId: string, subject: string): void;
  /** Forgets every decision of one tenant. */
  forgetTenant(tenantId: string): void;
  /** Forgets everything, for example after events may have been missed. */
  forgetAll(): void;
  /** Decisions held now; for tests and metrics. */
  readonly size: number;
}

/** The access service did not answer with a decision: callers fail closed (503). */
export class AccessUnavailableError extends Error {
  constructor(reason: string, cause?: unknown) {
    super(`The access service gave no decision: ${reason}`, { cause });
    this.name = 'AccessUnavailableError';
  }
}

interface Entry {
  readonly allowed: boolean;
  readonly expiresAt: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Only checks whose tenant is a UUID and whose subject is printable ASCII without spaces are cached:
 * then no part of the key holds a newline and the key splits unambiguously. Anything else is asked
 * every time (the access service refuses a tenant that is not a UUID).
 */
function cacheable(check: AccessCheck): boolean {
  return UUID.test(check.tenantId) && subjectSchema.safeParse(check.subject).success;
}

// Tenant ids are compared in lower case: events carry them so (the outbox lowercases them), while a
// path may hold any case that z.uuid() accepts.
function prefixOf(tenantId: string, subject?: string): string {
  const tenant = tenantId.toLowerCase();
  return subject === undefined ? `${tenant}\n` : `${tenant}\n${subject}\n`;
}

function keyOf(check: AccessCheck): string {
  const resource =
    check.resource === undefined ? '' : `${check.resource.type}\n${check.resource.id}`;
  return `${prefixOf(check.tenantId, check.subject)}${check.permission}\n${resource}`;
}

export function createAccessClient(options: AccessClientOptions): AccessClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const ttl = options.cacheTtlMs ?? 30_000;
  const maxEntries = options.maxEntries ?? 10_000;
  const timeoutMs = options.timeoutMs ?? 2000;
  const fetchDecision = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const cache = new Map<string, Entry>();
  // Bumped by every forget: a decision fetched across a forget may be stale and is not cached.
  let epoch = 0;

  function forgetPrefix(prefix: string): void {
    epoch += 1;
    for (const key of cache.keys()) if (key.startsWith(prefix)) cache.delete(key);
  }

  function remember(key: string, allowed: boolean): void {
    cache.delete(key);
    cache.set(key, { allowed, expiresAt: now() + ttl });
    while (cache.size > maxEntries) {
      const oldest = cache.keys().next();
      if (oldest.done === true) break;
      cache.delete(oldest.value);
    }
  }

  async function ask(check: AccessCheck): Promise<boolean> {
    let response: Response;
    try {
      response = await fetchDecision(`${baseUrl}${decisionPath(check.tenantId)}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${check.token}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          permission: check.permission,
          ...(check.resource === undefined ? {} : { resource: check.resource }),
        }),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
    } catch (error) {
      throw new AccessUnavailableError('request failed', error);
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new AccessUnavailableError(`status ${String(response.status)}`);
    }
    const parsed = decisionResponse.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) throw new AccessUnavailableError('invalid response');
    return parsed.data.allowed;
  }

  return {
    async isAllowed(check) {
      if (!cacheable(check)) return ask(check);
      const key = keyOf(check);
      const cached = cache.get(key);
      if (cached !== undefined) {
        if (cached.expiresAt > now()) return cached.allowed;
        cache.delete(key);
      }
      const startedAt = epoch;
      const allowed = await ask(check);
      if (epoch === startedAt) remember(key, allowed);
      return allowed;
    },
    forgetSubject(tenantId, subject) {
      forgetPrefix(prefixOf(tenantId, subject));
    },
    forgetTenant(tenantId) {
      forgetPrefix(prefixOf(tenantId));
    },
    forgetAll() {
      epoch += 1;
      cache.clear();
    },
    get size() {
      return cache.size;
    },
  };
}
