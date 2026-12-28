// Presentation layer: translates HTTP to use cases and back. registerOperations has already parsed
// params, query and body with the schemas in operations.ts, the same ones openapi.json publishes.
import { randomUUID } from 'node:crypto';
import { getRequestContext, HttpProblem, type OperationHandlers } from '@workspace/http';
import type { z } from 'zod';
import {
  LimitExceededError,
  MeterNotRecordableError,
  UnknownFeatureError,
  UnknownMeterError,
  type Entitlements,
  type EntitlementUseCases,
  type MeterUsage,
} from '../../application/entitlements.ts';
import { UsageRuleError } from '../../domain/usage.ts';
import type { entitlementOperations, entitlementsSchema, meterUsageSchema } from './operations.ts';

function toJson(usage: MeterUsage): z.input<typeof meterUsageSchema> {
  return {
    meter: usage.meter,
    kind: usage.kind,
    limit: usage.limit,
    used: usage.used,
    ...(usage.periodStart === undefined ? {} : { periodStart: usage.periodStart }),
  };
}

/** Maps errors of the inner layers to problem responses; anything else stays a 500. */
function toHttpProblem(error: unknown): unknown {
  if (error instanceof UnknownMeterError || error instanceof UnknownFeatureError) {
    return new HttpProblem(404, { detail: error.message });
  }
  if (error instanceof MeterNotRecordableError || error instanceof UsageRuleError) {
    return new HttpProblem(422, { detail: error.message });
  }
  if (error instanceof LimitExceededError) return new HttpProblem(409, { detail: error.message });
  return error;
}

/** The request id (x-request-id) correlates the request with the events it causes. */
export function correlationId(): string {
  return getRequestContext()?.requestId ?? randomUUID();
}

export function entitlementsJson(found: Entitlements): z.input<typeof entitlementsSchema> {
  return {
    plan: { key: found.plan.key, name: found.plan.name },
    features: [...found.features],
    meters: found.meters.map(toJson),
  };
}

export function entitlementHandlers(
  entitlements: EntitlementUseCases,
): OperationHandlers<typeof entitlementOperations> {
  return {
    getEntitlements: async ({ params }, _request, response) => {
      response.json(entitlementsJson(await entitlements.getEntitlements(params.tenantId)));
    },
    getFeature: async ({ params }, _request, response) => {
      const enabled = await entitlements
        .isFeatureEnabled(params.tenantId, params.feature)
        .catch((error: unknown) => {
          throw toHttpProblem(error);
        });
      response.json({ feature: params.feature, enabled });
    },
    recordUsage: async ({ params, body }, _request, response) => {
      const usage = await entitlements
        .recordUsage(params.tenantId, params.meter, body.quantity, correlationId())
        .catch((error: unknown) => {
          throw toHttpProblem(error);
        });
      response.json(toJson(usage));
    },
  };
}
