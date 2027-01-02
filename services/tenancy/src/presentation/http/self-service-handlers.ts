// Presentation layer: self-service tenants (docs/adr/0039). No permission is checked: the caller is
// no member of anything yet. The rules are in the use case: a verified address, no tenant already.
import { principalOf } from '@workspace/auth';
import { bindRequestTenant, HttpProblem, type OperationHandlers } from '@workspace/http';
import type { Logger } from '@workspace/logger';
import {
  ProvisioningConflictError,
  ProvisioningFailedError,
  ProvisioningInProgressError,
} from '../../application/provisioning.ts';
import {
  EmailNotVerifiedError,
  HasTenantError,
  SelfServiceUnavailableError,
  type SelfServiceUseCases,
} from '../../application/self-service.ts';
import { ProvisioningRuleError } from '../../domain/provisioning.ts';
import type { selfServiceOperations } from './operations.ts';

/** The names of the errors behind one, as names only: a message can name a host. */
function causesOf(error: Error): string[] {
  const causes: unknown[] =
    error.cause instanceof AggregateError ? error.cause.errors : [error.cause];
  return causes.map((cause) => (cause instanceof Error ? cause.name : 'unknown'));
}

/** Maps errors of the inner layers to problem responses; anything else stays a 500. */
function toHttpProblem(error: unknown, logger: Logger): unknown {
  if (error instanceof EmailNotVerifiedError)
    return new HttpProblem(403, { detail: error.message });
  if (error instanceof HasTenantError) {
    return new HttpProblem(409, { detail: error.message, code: 'has-tenant' });
  }
  if (error instanceof ProvisioningConflictError) {
    return new HttpProblem(409, { detail: error.message, code: 'slug-taken' });
  }
  if (error instanceof ProvisioningInProgressError) {
    return new HttpProblem(409, { detail: error.message });
  }
  if (error instanceof ProvisioningRuleError) {
    return new HttpProblem(422, { detail: error.message });
  }
  if (error instanceof SelfServiceUnavailableError || error instanceof ProvisioningFailedError) {
    logger.warn(
      {
        error: error.name,
        causes: causesOf(error),
        // Not rolled back: the tenant stays unfinished until its user asks for it again.
        ...(error instanceof ProvisioningFailedError ? { rolledBack: error.rolledBack } : {}),
      },
      'self-service tenant not made',
    );
    return new HttpProblem(503, { detail: 'A tenant cannot be made now. Try again later.' });
  }
  return error;
}

export function selfServiceHandlers(
  selfService: SelfServiceUseCases,
  logger: Logger,
): OperationHandlers<typeof selfServiceOperations> {
  return {
    createTenant: async ({ body }, _request, response) => {
      // The address only when Keycloak verified it (email_verified).
      const { subject, email } = principalOf(response);
      let tenant;
      try {
        tenant = await selfService.create(
          email === undefined ? { subject } : { subject, email },
          body,
        );
      } catch (error) {
        throw toHttpProblem(error, logger);
      }
      bindRequestTenant(tenant.id);
      if (!tenant.welcomed) logger.warn('welcome email not sent; the tenant was made');
      response.status(201).json({ id: tenant.id, slug: tenant.slug, name: tenant.name });
    },
  };
}
