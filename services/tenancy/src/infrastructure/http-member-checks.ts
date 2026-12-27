// What the entitlement and access services say about a tenant's members (docs/adr/0024), asked with
// the caller's own token, as the services ask the access service for decisions (docs/adr/0013):
// each service checks its own permissions, and none trusts another's word for the caller. Answers
// are parsed with Zod; anything unexpected is no answer, and the operation fails closed.
import { z } from 'zod';
import {
  MembersForbiddenError,
  MembersUnavailableError,
  type MemberChecks,
} from '../application/members.ts';

/** The entitlement service's meter of a tenant's members (services/entitlement, docs/adr/0019). */
export const MEMBERS_METER = 'members';

const entitlementsAnswer = z.object({
  meters: z.array(
    z.object({
      meter: z.string(),
      limit: z.number().int().nonnegative().nullable(),
    }),
  ),
});

const assignmentsAnswer = z.object({ items: z.array(z.unknown()) });

export interface MemberChecksOptions {
  readonly accessUrl: string;
  readonly entitlementUrl: string;
  /** How long to wait for each answer; 2 seconds by default, as for decisions. */
  readonly timeoutMs?: number;
  /** For tests. */
  readonly fetch?: typeof fetch;
}

export function httpMemberChecks(options: MemberChecksOptions): MemberChecks {
  const timeoutMs = options.timeoutMs ?? 2000;
  const send = options.fetch ?? fetch;

  async function ask<T>(url: URL, token: string, schema: z.ZodType<T>, what: string): Promise<T> {
    let response: Response;
    try {
      response = await send(url, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
    } catch (error) {
      throw new MembersUnavailableError(`${what}: request failed`, error);
    }
    if (response.status === 403) {
      await response.body?.cancel();
      throw new MembersForbiddenError(what);
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new MembersUnavailableError(`${what}: status ${String(response.status)}`);
    }
    const parsed = schema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) throw new MembersUnavailableError(`${what}: invalid response`);
    return parsed.data;
  }

  function url(base: string, pathname: string): URL {
    const target = new URL(base);
    target.pathname = `${target.pathname.replace(/\/+$/, '')}${pathname}`;
    return target;
  }

  return {
    async memberLimit(token, tenantId) {
      const answer = await ask(
        url(options.entitlementUrl, `/tenants/${encodeURIComponent(tenantId)}/entitlements`),
        token,
        entitlementsAnswer,
        "read the tenant's plan",
      );
      // A plan without the meter sets no limit for it.
      return answer.meters.find((meter) => meter.meter === MEMBERS_METER)?.limit ?? null;
    },

    async holdsRoles(token, tenantId, subject) {
      const target = url(
        options.accessUrl,
        `/v1/tenants/${encodeURIComponent(tenantId)}/assignments`,
      );
      target.searchParams.set('subject', subject);
      target.searchParams.set('limit', '1');
      const answer = await ask(target, token, assignmentsAnswer, "read the member's roles");
      return answer.items.length > 0;
    },
  };
}
