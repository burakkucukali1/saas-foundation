// The operator's calls (docs/adr/0038): a token of the operator's own Keycloak client through the
// client credentials grant, then the operator endpoints of the tenancy and entitlement services.
// Every answer is parsed before it is used. The secret goes to Keycloak only, never to the output.
import { z } from 'zod';

export const OPERATOR_CLIENT_ID = 'operator-service';

export type Fetch = typeof fetch;

const TIMEOUT_MS = 10_000;

/** An answer that was not the one asked for: its status and, when it sent one, the problem's title. */
export class OperatorRequestError extends Error {
  readonly status: number;

  constructor(what: string, status: number, title: string | undefined) {
    super(`${what} failed (${String(status)}${title === undefined ? '' : `: ${title}`}).`);
    this.name = 'OperatorRequestError';
    this.status = status;
  }
}

const tokenResponse = z.object({ access_token: z.string().min(1) });
const problem = z.object({ title: z.string() });

async function failure(what: string, response: Response): Promise<OperatorRequestError> {
  const body: unknown = await response.json().catch(() => undefined);
  const parsed = problem.safeParse(body);
  return new OperatorRequestError(
    what,
    response.status,
    parsed.success ? parsed.data.title : undefined,
  );
}

/** An access token of `operator-service`, from the realm's token endpoint. */
export async function operatorToken(
  issuer: string,
  clientSecret: string,
  fetchFn: Fetch = fetch,
): Promise<string> {
  const response = await fetchFn(`${issuer}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: OPERATOR_CLIENT_ID,
      client_secret: clientSecret,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  // Keycloak's error body is OAuth's, not a problem: its status says enough.
  if (!response.ok)
    throw new OperatorRequestError('The operator token', response.status, undefined);
  return tokenResponse.parse(await response.json()).access_token;
}

const tenantSchema = z.object({
  id: z.uuid(),
  slug: z.string(),
  name: z.string(),
  placement: z.string(),
  status: z.string(),
  createdAt: z.string(),
});
const tenantsSchema = z.object({ items: z.array(tenantSchema) });
const membersSchema = z.object({
  items: z.array(z.object({ subject: z.string(), since: z.string() })),
});
const entitlementsSchema = z.object({
  plan: z.object({ key: z.string(), name: z.string() }),
  features: z.array(z.string()),
  meters: z.array(z.record(z.string(), z.unknown())),
});
const planAssignmentSchema = z.object({
  plan: z.string(),
  previousPlan: z.string(),
  changed: z.boolean(),
});

export type OperatorTenant = z.infer<typeof tenantSchema>;

export interface OperatorApi {
  listTenants(
    limit: number | undefined,
    after: string | undefined,
  ): Promise<z.infer<typeof tenantsSchema>>;
  showTenant(tenant: string): Promise<OperatorTenant>;
  listMembers(tenantId: string): Promise<z.infer<typeof membersSchema>>;
  showPlan(tenantId: string): Promise<z.infer<typeof entitlementsSchema>>;
  changePlan(tenantId: string, plan: string): Promise<z.infer<typeof planAssignmentSchema>>;
}

export interface OperatorApiOptions {
  readonly tenancyUrl: string;
  readonly entitlementUrl: string;
  readonly token: string;
  readonly fetch?: Fetch;
}

/** The operator endpoints, called with the operator's token. */
export function operatorApi(options: OperatorApiOptions): OperatorApi {
  const fetchFn = options.fetch ?? fetch;
  const call = async <T>(
    what: string,
    url: string,
    schema: z.ZodType<T>,
    init: { method?: 'PUT'; body?: unknown } = {},
  ): Promise<T> => {
    const response = await fetchFn(url, {
      method: init.method ?? 'GET',
      headers: {
        authorization: `Bearer ${options.token}`,
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw await failure(what, response);
    return schema.parse(await response.json());
  };
  const tenants = `${options.tenancyUrl}/operator/tenants`;
  const entitlement = (tenantId: string): string =>
    `${options.entitlementUrl}/operator/tenants/${encodeURIComponent(tenantId)}`;
  return {
    listTenants: (limit, after) => {
      const query = new URLSearchParams();
      if (limit !== undefined) query.set('limit', String(limit));
      if (after !== undefined) query.set('after', after);
      const suffix = query.size === 0 ? '' : `?${query.toString()}`;
      return call('Listing the tenants', `${tenants}${suffix}`, tenantsSchema);
    },
    showTenant: (tenant) =>
      call('Showing the tenant', `${tenants}/${encodeURIComponent(tenant)}`, tenantSchema),
    listMembers: (tenantId) =>
      call(
        'Listing the members',
        `${tenants}/${encodeURIComponent(tenantId)}/members`,
        membersSchema,
      ),
    showPlan: (tenantId) =>
      call('Showing the plan', `${entitlement(tenantId)}/entitlements`, entitlementsSchema),
    changePlan: (tenantId, plan) =>
      call('Changing the plan', `${entitlement(tenantId)}/plan`, planAssignmentSchema, {
        method: 'PUT',
        body: { plan },
      }),
  };
}
