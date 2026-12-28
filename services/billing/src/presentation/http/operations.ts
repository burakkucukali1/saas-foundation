// The HTTP contract: one entry per operation, used for the routes and for openapi.json.
// Deny by default (docs/adr/0013): every operation requires a valid access token (Bearer, from
// Keycloak; docs/adr/0009) and names the permission it needs. The access service decides whether the
// caller holds it in the tenant of the path; the database keeps tenants apart as well (row-level
// security, docs/adr/0010). The webhook route is not here: the provider signs it instead of sending
// a token (webhook-routes.ts).
import type { ApiInfo, ApiOperation } from '@workspace/http';
import { z } from 'zod';
import { BILLING_PLAN_KEYS, RETURN_PATH } from '../../domain/billing.ts';

export const API_INFO: ApiInfo = {
  title: 'billing service',
  version: '0.1.0',
  description:
    "The tenant's subscription with a payment provider, which sets its entitlement plan (docs/adr/0037). Payment happens on the provider's hosted pages only.",
};

const planKey = z.enum(BILLING_PLAN_KEYS);

export const subscriptionSchema = z.strictObject({
  provider: z.string(),
  /** The bought plan; null for a price of no plan of the catalog. */
  plan: planKey.nullable(),
  status: z.enum(['active', 'past-due', 'ended']),
  cancelAtPeriodEnd: z.boolean(),
  currentPeriodEnd: z.iso.datetime().nullable(),
});

export const billingSchema = z.strictObject({
  /** The configured payment provider; null when none is, and nothing can be bought. */
  provider: z.string().nullable(),
  plans: z.array(z.strictObject({ key: planKey, name: z.string() })),
  subscription: subscriptionSchema.nullable(),
});

export const invoiceSchema = z.strictObject({
  id: z.string(),
  amount: z.number().int().nonnegative(),
  currency: z.string(),
  status: z.enum(['draft', 'open', 'paid', 'uncollectible', 'void']),
  issuedAt: z.iso.datetime(),
});

const returnPath = z.string().max(100).regex(RETURN_PATH);

export const checkoutBody = z.strictObject({
  plan: planKey,
  /** The tenant page of the web app to come back to, such as `/t/acme`. */
  returnPath,
});

export const portalBody = z.strictObject({ returnPath });

const hostedPage = z.strictObject({ url: z.url() });

/** Every subscription belongs to one tenant; its id leads the path (docs/adr/0010). */
export const tenantParams = z.strictObject({ tenantId: z.uuid() });

export const listInvoicesQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const billingOperations = [
  {
    operationId: 'getBilling',
    method: 'get',
    path: '/tenants/:tenantId/billing',
    summary: "The tenant's subscription and the plans it can buy",
    params: tenantParams,
    responses: { 200: { description: 'Billing of the tenant', schema: billingSchema } },
    permission: 'billing.subscription.read',
  },
  {
    operationId: 'listInvoices',
    method: 'get',
    path: '/tenants/:tenantId/invoices',
    summary: "The tenant's invoices, newest first",
    params: tenantParams,
    query: listInvoicesQuery,
    responses: {
      200: {
        description: 'The invoices',
        schema: z.strictObject({ items: z.array(invoiceSchema) }),
      },
    },
    permission: 'billing.subscription.read',
  },
  {
    operationId: 'startCheckout',
    method: 'post',
    path: '/tenants/:tenantId/checkout-sessions',
    summary:
      'A hosted checkout page of the provider for a subscription to the plan (409: the tenant has one; change it in the portal)',
    params: tenantParams,
    body: checkoutBody,
    responses: { 201: { description: 'The hosted page', schema: hostedPage } },
    problems: [409, 503],
    permission: 'billing.subscription.manage',
  },
  {
    operationId: 'openPortal',
    method: 'post',
    path: '/tenants/:tenantId/portal-sessions',
    summary:
      "A hosted page of the provider for the tenant's payment method, invoices and cancelling",
    params: tenantParams,
    body: portalBody,
    responses: { 201: { description: 'The hosted page', schema: hostedPage } },
    problems: [409, 503],
    permission: 'billing.subscription.manage',
  },
  {
    operationId: 'cancelSubscription',
    method: 'post',
    path: '/tenants/:tenantId/subscription/cancel',
    summary: 'End the subscription at the end of the period it is paid for',
    params: tenantParams,
    responses: { 200: { description: 'The subscription after', schema: subscriptionSchema } },
    problems: [409, 503],
    permission: 'billing.subscription.manage',
  },
  {
    operationId: 'resumeSubscription',
    method: 'post',
    path: '/tenants/:tenantId/subscription/resume',
    summary: 'Keep renewing a subscription that was to end at the end of its period',
    params: tenantParams,
    responses: { 200: { description: 'The subscription after', schema: subscriptionSchema } },
    problems: [409, 503],
    permission: 'billing.subscription.manage',
  },
] as const satisfies readonly ApiOperation[];
