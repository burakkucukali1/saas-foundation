// What the entitlement and access services say about a tenant's members (docs/adr/0024). The plan's
// limit is asked with the caller's own token, as the services ask the access service for decisions
// (docs/adr/0013): each service checks its own permissions, and none trusts another's word for the
// caller. A removal is reserved with this service's own token (docs/adr/0034): the access service
// takes it from no one else, so no user picks the version. Answers are parsed with Zod; anything
// unexpected is no answer, and the operation fails closed.
import { ServiceTokenUnavailableError, type ServiceTokens } from '@workspace/auth';
import { z } from 'zod';
import {
  MemberHoldsRolesError,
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

export interface MemberChecksOptions {
  readonly accessUrl: string;
  readonly entitlementUrl: string;
  /** This service's own access tokens (client `tenancy-service`), for the removal's reservation. */
  readonly serviceTokens: ServiceTokens;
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

    async beginRemoval(tenantId, subject, version) {
      const what = "reserve the member's removal";
      let token: string;
      try {
        token = await options.serviceTokens.token();
      } catch (error) {
        if (!(error instanceof ServiceTokenUnavailableError)) throw error;
        throw new MembersUnavailableError(`${what}: no service token`, error);
      }
      let response: Response;
      try {
        response = await send(
          url(options.accessUrl, `/v1/tenants/${encodeURIComponent(tenantId)}/removals`),
          {
            method: 'POST',
            headers: {
              authorization: `Bearer ${token}`,
              accept: 'application/json',
              'content-type': 'application/json',
            },
            body: JSON.stringify({ subject, version }),
            signal: AbortSignal.timeout(timeoutMs),
            redirect: 'error',
          },
        );
      } catch (error) {
        throw new MembersUnavailableError(`${what}: request failed`, error);
      }
      await response.body?.cancel();
      if (response.status === 204) return;
      // The subject still holds roles (or a later membership change came first): nothing reserved.
      if (response.status === 409) throw new MemberHoldsRolesError();
      // A refusal of this service's own token is a misconfiguration, not the caller's fault: 503.
      throw new MembersUnavailableError(`${what}: status ${String(response.status)}`);
    },
  };
}
