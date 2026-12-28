// Runs one operator action (docs/adr/0038) and returns what to print. A tenant is always looked up
// in the tenancy service first, by its slug or its id, and that look-up is recorded in the tenant's
// audit trail too: the entitlement service knows no tenant registry, so a mistyped id must stop
// here (404) instead of giving a plan to a tenant that does not exist.
import type { OperatorCommand } from './operator-args.ts';
import type { OperatorApi } from './operator-api.ts';

async function tenantId(api: OperatorApi, tenant: string): Promise<string> {
  return (await api.showTenant(tenant)).id;
}

/** The action's result, as the services answered it. */
export async function runOperatorCommand(
  command: OperatorCommand,
  api: OperatorApi,
): Promise<unknown> {
  switch (command.action) {
    case 'tenants list':
      return api.listTenants(command.limit, command.after);
    case 'tenant show':
      return api.showTenant(command.tenant);
    case 'members list':
      return api.listMembers(await tenantId(api, command.tenant));
    case 'plan show':
      return api.showPlan(await tenantId(api, command.tenant));
    case 'plan change':
      return api.changePlan(await tenantId(api, command.tenant), command.plan);
  }
}
