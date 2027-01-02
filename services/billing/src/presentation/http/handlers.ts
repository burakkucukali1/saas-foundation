// Presentation layer: translates HTTP to use cases and back. registerOperations has already parsed
// params, query and body with the schemas in operations.ts, the same ones openapi.json publishes.
import { randomUUID } from 'node:crypto';
import { principalOf } from '@workspace/auth';
import { getRequestContext, HttpProblem, type OperationHandlers } from '@workspace/http';
import type { z } from 'zod';
import {
  BillingNotConfiguredError,
  NoCustomerError,
  NoSubscriptionError,
  SubscriptionExistsError,
  type BillingUseCases,
} from '../../application/billing.ts';
import { BillingRuleError, type Invoice, type Subscription } from '../../domain/billing.ts';
import type { billingOperations, invoiceSchema, subscriptionSchema } from './operations.ts';

export function subscriptionJson(subscription: Subscription): z.input<typeof subscriptionSchema> {
  return {
    provider: subscription.provider,
    plan: subscription.plan,
    status: subscription.status,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    currentPeriodEnd: subscription.currentPeriodEnd?.toISOString() ?? null,
  };
}

function invoiceJson(invoice: Invoice): z.input<typeof invoiceSchema> {
  return {
    id: invoice.externalId,
    amount: invoice.amount,
    currency: invoice.currency,
    status: invoice.status,
    issuedAt: invoice.issuedAt.toISOString(),
  };
}

/** Maps errors of the inner layers to problem responses; anything else stays a 500. */
function toHttpProblem(error: unknown): unknown {
  if (error instanceof BillingRuleError) return new HttpProblem(422, { detail: error.message });
  if (error instanceof SubscriptionExistsError) {
    return new HttpProblem(409, {
      detail: 'The tenant has a subscription already. Change it in the portal.',
    });
  }
  if (error instanceof NoSubscriptionError || error instanceof NoCustomerError) {
    return new HttpProblem(409, { detail: error.message });
  }
  if (error instanceof BillingNotConfiguredError) {
    return new HttpProblem(503, { detail: 'Billing is not configured.' });
  }
  return error;
}

function rethrow(error: unknown): never {
  throw toHttpProblem(error);
}

/** The request id (x-request-id) correlates the request with the events it causes. */
export function correlationId(): string {
  return getRequestContext()?.requestId ?? randomUUID();
}

export function billingHandlers(
  billing: BillingUseCases,
): OperationHandlers<typeof billingOperations> {
  return {
    getBilling: async ({ params }, _request, response) => {
      const overview = await billing.getBilling(params.tenantId).catch(rethrow);
      response.json({
        provider: overview.provider,
        plans: overview.plans.map(({ key, name }) => ({ key, name })),
        subscription:
          overview.subscription === null ? null : subscriptionJson(overview.subscription),
      });
    },
    listInvoices: async ({ params, query }, _request, response) => {
      const items = await billing.listInvoices(params.tenantId, query.limit).catch(rethrow);
      response.json({ items: items.map(invoiceJson) });
    },
    startCheckout: async ({ params, body }, _request, response) => {
      const page = await billing
        .startCheckout(params.tenantId, body.plan, body.returnPath, correlationId())
        .catch(rethrow);
      response.status(201).json(page);
    },
    openPortal: async ({ params, body }, _request, response) => {
      const page = await billing.openPortal(params.tenantId, body.returnPath).catch(rethrow);
      response.status(201).json(page);
    },
    cancelSubscription: async ({ params }, _request, response) => {
      const after = await billing
        .setCancelAtPeriodEnd(params.tenantId, true, principalOf(response).subject, correlationId())
        .catch(rethrow);
      response.json(subscriptionJson(after));
    },
    resumeSubscription: async ({ params }, _request, response) => {
      const after = await billing
        .setCancelAtPeriodEnd(
          params.tenantId,
          false,
          principalOf(response).subject,
          correlationId(),
        )
        .catch(rethrow);
      response.json(subscriptionJson(after));
    },
  };
}
