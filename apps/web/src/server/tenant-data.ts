import 'server-only';
import { ApiError, apiPath, createApiClient, type ApiClient } from '@workspace/web-core';
import { cache } from 'react';
import { z } from 'zod';
import {
  assignmentSchema,
  auditRecordsSchema,
  billingSchema,
  emailSubscriptionSchema,
  hostedPageSchema,
  entitlementsSchema,
  invitationsSchema,
  notificationsSchema,
  roleSchema,
  rolesSchema,
  TENANT_SLUG,
  tenantSchema,
  type Assignment,
  type AuditRecords,
  type Billing,
  type HostedPage,
  type HostedPageRequest,
  type Invitations,
  type Members,
  type NewInvitation,
  type NewTenant,
  type RoleRef,
  type EmailSubscription,
  type EmailSubscriptionRequest,
  type Entitlements,
  type NewRole,
  type Notifications,
  type Role,
  type Roles,
  type Tenant,
} from '../lib/tenant-schemas.ts';
import { currentAccessToken } from './access-token.ts';
import { webRuntime } from './runtime.ts';

export { NotSignedInError } from './access-token.ts';

// The tenant data pages may show, fetched from the services with the user's token. It returns data,
// never a token (.dependency-cruiser.mjs: pages-get-no-tokens). The tenant always comes from the
// tenancy service, which checks the membership; a slug from the URL is only a name to look up
// (docs/adr/0010).

type Service = 'tenancy' | 'access' | 'entitlement' | 'audit' | 'notification' | 'billing';

async function client(service: Service, timeoutMs?: number): Promise<ApiClient> {
  const { config } = await webRuntime();
  const baseUrl = {
    tenancy: config.tenancyUrl,
    access: config.accessUrl,
    entitlement: config.entitlementUrl,
    audit: config.auditUrl,
    notification: config.notificationUrl,
    billing: config.billingUrl,
  }[service];
  return createApiClient({
    baseUrl,
    headers: async () => ({ authorization: `Bearer ${await currentAccessToken()}` }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}

/**
 * The signed-in user's tenants. Asked once per server render (React's cache): the layout's sidebar
 * and the page share the answer (docs/adr/0025).
 */
export const myTenants = cache(async (): Promise<Tenant[]> => {
  const tenancy = await client('tenancy');
  const { items } = await tenancy.get('/me/tenants', z.object({ items: z.array(tenantSchema) }));
  return items;
});

/**
 * The tenant of a slug, when the signed-in user is a member; undefined otherwise. The tenancy
 * service answers 403 alike for a tenant that exists and one that does not.
 */
export async function tenantBySlug(slug: string): Promise<Tenant | undefined> {
  if (!TENANT_SLUG.test(slug)) return undefined;
  const tenancy = await client('tenancy');
  try {
    return await tenancy.get(apiPath`/tenants/${slug}`, tenantSchema);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
      return undefined;
    }
    throw error;
  }
}

/** The system roles and the tenant's own roles (needs access.roles.read in the tenant). */
export async function rolesOf(tenant: Tenant): Promise<Roles> {
  const access = await client('access');
  return access.get(apiPath`/v1/tenants/${tenant.id}/roles`, rolesSchema);
}

/**
 * The tenant's plan, features and usage. `'hidden'` when the user may not see them (only roles with
 * entitlement.entitlements.read may): that is not a failure, the page simply leaves the panel out.
 */
export async function entitlementsOf(tenant: Tenant): Promise<Entitlements | 'hidden'> {
  const entitlement = await client('entitlement');
  try {
    return await entitlement.get(apiPath`/tenants/${tenant.id}/entitlements`, entitlementsSchema);
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return 'hidden';
    throw error;
  }
}

/**
 * The tenant's subscription and the plans it can buy (billing service). `'hidden'` when the user
 * may not see them (only roles with billing.subscription.read may): the page then leaves the panel
 * out.
 */
export async function billingOf(tenant: Tenant): Promise<Billing | 'hidden'> {
  const billing = await client('billing');
  try {
    return await billing.get(apiPath`/tenants/${tenant.id}/billing`, billingSchema);
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return 'hidden';
    throw error;
  }
}

/**
 * A hosted page of the payment provider: checkout for a plan, or the portal (needs
 * billing.subscription.manage). The provider sends the user back to the tenant's page, whose path
 * comes from the tenancy service's slug, never from the browser.
 */
export async function hostedPageFor(
  tenant: Tenant,
  request: HostedPageRequest,
): Promise<HostedPage> {
  const billing = await client('billing');
  const returnPath = `/t/${tenant.slug}`;
  const page = await billing.request(
    'POST',
    request.page === 'checkout'
      ? apiPath`/tenants/${tenant.id}/checkout-sessions`
      : apiPath`/tenants/${tenant.id}/portal-sessions`,
    {
      body: request.page === 'checkout' ? { plan: request.plan, returnPath } : { returnPath },
      schema: hostedPageSchema,
    },
  );
  if (page === undefined) throw new ApiError(502);
  return page;
}

/**
 * Ends the tenant's subscription at the end of the period it is paid for, or keeps it renewing
 * (needs billing.subscription.manage). The plan changes when the billing service says so.
 */
export async function setCancelAtPeriodEnd(tenant: Tenant, cancel: boolean): Promise<void> {
  const billing = await client('billing');
  await billing.request(
    'POST',
    cancel
      ? apiPath`/tenants/${tenant.id}/subscription/cancel`
      : apiPath`/tenants/${tenant.id}/subscription/resume`,
    { schema: z.object({ cancelAtPeriodEnd: z.boolean() }) },
  );
}

/** How many of the latest audit records the tenant page shows. */
export const RECENT_ACTIVITY = 10;

/**
 * The tenant's latest audit records, newest first. `'hidden'` when the user may not see them (only
 * roles with audit.records.read may): that is not a failure, the page simply leaves the panel out.
 */
export async function recentActivityOf(tenant: Tenant): Promise<AuditRecords | 'hidden'> {
  const audit = await client('audit');
  try {
    return await audit.get(
      apiPath`/tenants/${tenant.id}/audit-records?limit=${String(RECENT_ACTIVITY)}`,
      auditRecordsSchema,
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return 'hidden';
    throw error;
  }
}

/** How many of the latest notifications the tenant page shows. */
export const RECENT_NOTIFICATIONS = 10;

/** The notifications panel's data: the latest notifications, and the user's email subscription. */
export interface NotificationPanelData {
  readonly notifications: Notifications;
  readonly subscription: EmailSubscription;
}

/**
 * The tenant's latest notifications and the user's email subscription. `'hidden'` when the user
 * may not see them (only roles with notification.notifications.read may): the page then leaves the
 * panel out.
 */
export async function notificationPanelOf(
  tenant: Tenant,
): Promise<NotificationPanelData | 'hidden'> {
  const notification = await client('notification');
  try {
    const [notifications, subscription] = await Promise.all([
      notification.get(
        apiPath`/tenants/${tenant.id}/notifications?limit=${String(RECENT_NOTIFICATIONS)}`,
        notificationsSchema,
      ),
      notification.get(apiPath`/tenants/${tenant.id}/email-subscription`, emailSubscriptionSchema),
    ]);
    return { notifications, subscription };
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return 'hidden';
    throw error;
  }
}

/**
 * Subscribes the user to the tenant's notifications by email, in a language. The notification
 * service takes the address from the user's verified token; the tenant's name, which the emails
 * use, comes from the tenancy service (`tenant`), not from the browser.
 */
export async function subscribeByEmail(
  tenant: Tenant,
  request: EmailSubscriptionRequest,
): Promise<EmailSubscription> {
  const notification = await client('notification');
  const subscription = await notification.request(
    'PUT',
    apiPath`/tenants/${tenant.id}/email-subscription`,
    {
      body: { locale: request.locale, tenantName: emailTenantName(tenant.name) },
      schema: emailSubscriptionSchema,
    },
  );
  if (subscription === undefined) throw new ApiError(502);
  return subscription;
}

/**
 * The tenant's name as the emails may carry it: without control or invisible format characters
 * (bidirectional controls and marks, zero-width spaces), which the notification service refuses (the tenancy service allows them).
 */
export function emailTenantName(name: string): string {
  const cleaned = name
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\p{Cf}/gu, '')
    .trim();
  return cleaned === '' ? '-' : cleaned;
}

/** Ends the user's email subscription to the tenant's notifications. */
export async function unsubscribeByEmail(tenant: Tenant): Promise<void> {
  const notification = await client('notification');
  await notification.request('DELETE', apiPath`/tenants/${tenant.id}/email-subscription`);
}

/** Logs a failed call that the page goes on without: the kind of failure and the status only. */
export async function reportFailure(what: string, error: unknown): Promise<void> {
  const { logger } = await webRuntime();
  logger.warn(
    {
      error: error instanceof Error ? error.name : 'unknown',
      status: error instanceof ApiError ? error.status : undefined,
    },
    what,
  );
}

/**
 * Deletes a role of the tenant (needs access.roles.manage and the role's permissions). The access
 * service then tells the services caching its decisions (access.role.changed.v1).
 */
export async function deleteRole(tenant: Tenant, roleId: string): Promise<void> {
  const access = await client('access');
  await access.request('DELETE', apiPath`/v1/tenants/${tenant.id}/roles/${roleId}`);
}

/** Creates a role of the tenant (needs access.roles.manage and the role's permissions). */
export async function createRole(tenant: Tenant, role: NewRole): Promise<Role> {
  const access = await client('access');
  const created = await access.request('POST', apiPath`/v1/tenants/${tenant.id}/roles`, {
    body: { name: role.name, permissions: role.permissions },
    schema: roleSchema,
  });
  if (created === undefined) throw new ApiError(502);
  return created;
}

/**
 * Replaces a tenant role's name and permissions (needs access.roles.manage, and both the old and
 * the new permissions). The access service then tells the services caching its decisions
 * (access.role.changed.v1).
 */
export async function updateRole(tenant: Tenant, roleId: string, role: NewRole): Promise<Role> {
  const access = await client('access');
  const updated = await access.request('PUT', apiPath`/v1/tenants/${tenant.id}/roles/${roleId}`, {
    body: { name: role.name, permissions: role.permissions },
    schema: roleSchema,
  });
  if (updated === undefined) throw new ApiError(502);
  return updated;
}

/** The most assignments read at once: the access service's own limit for one page. */
const ASSIGNMENT_PAGE = 500;

async function assignmentsOf(tenant: Tenant, subject?: string): Promise<Assignment[]> {
  const access = await client('access');
  const query = subject === undefined ? '' : `subject=${encodeURIComponent(subject)}&`;
  const { items } = await access.get(
    `${apiPath`/v1/tenants/${tenant.id}/assignments`}?${query}limit=${String(ASSIGNMENT_PAGE)}`,
    z.object({ items: z.array(assignmentSchema) }),
  );
  return items;
}

/**
 * The tenant's members (tenancy service), each with the roles it holds tenant-wide (access
 * service). `'hidden'` when the user may not see them: only roles with tenancy.members.read and
 * access.assignments.read may, and that is not a failure.
 */
async function membershipsOf(tenant: Tenant): Promise<{ subject: string; since: string }[]> {
  const tenancy = await client('tenancy');
  const { items } = await tenancy.get(
    apiPath`/tenants/${tenant.id}/members`,
    z.object({ items: z.array(z.object({ subject: z.string(), since: z.iso.datetime() })) }),
  );
  return items;
}

export async function membersOf(tenant: Tenant): Promise<Members | 'hidden'> {
  try {
    const [memberships, assignments] = await Promise.all([
      membershipsOf(tenant),
      assignmentsOf(tenant),
    ]);
    const members = { items: memberships };
    return {
      items: members.items.map((member) => ({
        ...member,
        roles: assignments
          .filter((each) => each.subject === member.subject && each.resource === undefined)
          .map((each) => each.role),
      })),
    };
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return 'hidden';
    throw error;
  }
}

function sameRole(left: RoleRef, right: RoleRef): boolean {
  if (left.kind === 'system') return right.kind === 'system' && right.key === left.key;
  return right.kind === 'tenant' && right.roleId === left.roleId;
}

async function giveRole(tenant: Tenant, subject: string, role: RoleRef): Promise<void> {
  const access = await client('access');
  await access.request('POST', apiPath`/v1/tenants/${tenant.id}/assignments`, {
    body: { subject, role },
    schema: assignmentSchema,
  });
}

async function takeAssignment(tenant: Tenant, assignmentId: string): Promise<void> {
  const access = await client('access');
  await access.request('DELETE', apiPath`/v1/tenants/${tenant.id}/assignments/${assignmentId}`);
}

/**
 * The tenant's open invitations (tenancy service; needs tenancy.members.read). Each holds a seat of
 * the plan's member limit until it is accepted, withdrawn or expires (docs/adr/0035).
 */
export async function invitationsOf(tenant: Tenant): Promise<Invitations> {
  const tenancy = await client('tenancy');
  return tenancy.get(apiPath`/tenants/${tenant.id}/invitations`, invitationsSchema);
}

/**
 * The tenancy service waits up to 35 s while the invitation's email is sent, retries included
 * (docs/adr/0048). Giving up sooner would show a failure for an invitation that goes out.
 */
const INVITE_TIMEOUT_MS = 45_000;

/**
 * Invites an address (tenancy service, within the plan's member limit; needs
 * tenancy.members.manage). The tenancy service has the notification service email the link before
 * it answers; the invited user joins without a role, which a member then gives in the panel.
 */
export async function invite(tenant: Tenant, invitation: NewInvitation): Promise<void> {
  const tenancy = await client('tenancy', INVITE_TIMEOUT_MS);
  await tenancy.request('POST', apiPath`/tenants/${tenant.id}/invitations`, {
    body: { email: invitation.email, locale: invitation.locale },
    schema: z.object({ id: z.uuid() }),
  });
}

/** Withdraws an open invitation: its link stops working, and its seat is free again. */
export async function withdrawInvitation(tenant: Tenant, invitationId: string): Promise<void> {
  const tenancy = await client('tenancy');
  await tenancy.request('DELETE', apiPath`/tenants/${tenant.id}/invitations/${invitationId}`);
}

/**
 * The tenancy service waits for the provisioning saga, which waits up to 20 s for the access
 * service's answer, then up to 10 s for the notification service to take the welcome email (docs/adr/0039).
 */
const CREATE_TENANT_TIMEOUT_MS = 45_000;

/**
 * Makes a tenant for the signed-in user, who becomes its owner (docs/adr/0039). The tenancy service
 * takes the owner from the user's token and decides whether they may.
 */
export async function createTenant(request: NewTenant): Promise<Tenant> {
  const tenancy = await client('tenancy', CREATE_TENANT_TIMEOUT_MS);
  const tenant = await tenancy.request('POST', '/tenants', { body: request, schema: tenantSchema });
  if (tenant === undefined) throw new ApiError(502);
  return tenant;
}

/**
 * Accepts an invitation with its link's token. The tenancy service checks that the signed-in
 * user's verified address is the one it went to; the answer is the tenant they now belong to.
 */
export async function acceptInvitation(token: string): Promise<Tenant> {
  const tenancy = await client('tenancy');
  const tenant = await tenancy.request('POST', '/invitations/accept', {
    body: { token },
    schema: tenantSchema,
  });
  if (tenant === undefined) throw new ApiError(502);
  return tenant;
}

/**
 * Gives a member another tenant-wide role: the new one first, then the others are taken away, so
 * the member is never left without one. The access service's rules apply to each step: no
 * escalation, and the last owner stays (409). A subject that is not a member is "not found": this
 * route gives roles to members only.
 */
export async function changeMemberRole(
  tenant: Tenant,
  subject: string,
  role: RoleRef,
): Promise<void> {
  if (!(await membershipsOf(tenant)).some((member) => member.subject === subject)) {
    throw new ApiError(404);
  }
  const held = (await assignmentsOf(tenant, subject)).filter((each) => each.resource === undefined);
  if (!held.some((each) => sameRole(each.role, role))) await giveRole(tenant, subject, role);
  for (const each of held.filter((assignment) => !sameRole(assignment.role, role))) {
    await takeAssignment(tenant, each.id);
  }
}

/**
 * Removes a member: first every role it holds in the tenant (access service, under its rules: the
 * last owner stays), then the membership (tenancy service, which refuses while roles are left).
 * The owner role goes last, so a last owner who is refused (409) keeps their other roles too.
 */
export async function removeMember(tenant: Tenant, subject: string): Promise<void> {
  const held = await assignmentsOf(tenant, subject);
  const isOwner = (each: Assignment): boolean =>
    each.role.kind === 'system' && each.role.key === 'owner';
  for (const each of [...held.filter((one) => !isOwner(one)), ...held.filter(isOwner)]) {
    await takeAssignment(tenant, each.id);
  }
  const tenancy = await client('tenancy');
  await tenancy.request('DELETE', apiPath`/tenants/${tenant.id}/members/${subject}`);
}
