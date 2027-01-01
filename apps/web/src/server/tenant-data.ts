import 'server-only';
import { ApiError, apiPath } from '@workspace/web-core';
import { setTimeout as wait } from 'node:timers/promises';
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
  membersSchema,
  notificationsSchema,
  permissionsSchema,
  roleSchema,
  rolesSchema,
  TENANT_SLUG,
  tenantSchema,
  type Assignment,
  type AuditRecords,
  type Billing,
  type HostedPage,
  type HostedPageRequest,
  type InvitationResend,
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
import { billingHref } from '../lib/navigation.ts';
import { webRuntime } from './runtime.ts';
import { client } from './service-client.ts';

export { NotSignedInError } from './access-token.ts';

// The tenant data pages may show, fetched from the services with the user's token. It returns data,
// never a token (.dependency-cruiser.mjs: pages-get-no-tokens). The tenant always comes from the
// tenancy service, which checks the membership; a slug from the URL is only a name to look up
// (docs/adr/0010).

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
 * service answers 403 alike for a tenant that exists and one that does not. Asked once per server
 * render, as a settings page and its layout both ask.
 */
export const tenantBySlug = cache(async (slug: string): Promise<Tenant | undefined> => {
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
});

/**
 * Everything the signed-in user may do in the tenant (docs/adr/0057). The one place the web app
 * learns it from: pages show or hide by this list and never work it out from role names. Asked once
 * per server render. It decides nothing: each service checks every request itself.
 */
export async function permissionsOf(tenant: Tenant): Promise<ReadonlySet<string>> {
  return permissionsIn(tenant.id);
}

/** By the id, as the layout and the page have the tenant from different answers. */
const permissionsIn = cache(async (tenantId: string): Promise<ReadonlySet<string>> => {
  const access = await client('access');
  const { permissions } = await access.get(
    apiPath`/v1/tenants/${tenantId}/permissions`,
    permissionsSchema,
  );
  return new Set(permissions);
});

/** A page does not wait longer than this for the links of its sidebar. */
const SIDEBAR_WAIT_MS = 2_000;

/**
 * The permissions for the sidebar's links (docs/adr/0064), or undefined when the access service fails
 * or takes too long: the page is not held up, and the browser asks again.
 */
export async function sidebarPermissions(
  tenant: Tenant,
  waitMs = SIDEBAR_WAIT_MS,
): Promise<ReadonlySet<string> | undefined> {
  const held = permissionsOf(tenant).catch(async (error: unknown) => {
    await reportFailure('sidebar permissions failed', error);
    return undefined;
  });
  return Promise.race([held, wait(waitMs, undefined, { ref: false })]);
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
 * billing.subscription.manage). The provider sends the user back to the tenant's billing page, whose path
 * comes from the tenancy service's slug, never from the browser.
 */
export async function hostedPageFor(
  tenant: Tenant,
  request: HostedPageRequest,
): Promise<HostedPage> {
  const billing = await client('billing');
  const returnPath = billingHref(tenant.slug);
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

/** How many audit records the activity page reads: more than it shows, as some say the same again. */
const AUDIT_PAGE = 50;

/**
 * The tenant's latest audit records, newest first. `'hidden'` when the user may not see them (only
 * roles with audit.records.read may): that is not a failure, the page says so.
 */
export async function recentActivityOf(tenant: Tenant): Promise<AuditRecords | 'hidden'> {
  const audit = await client('audit');
  try {
    return await audit.get(
      apiPath`/tenants/${tenant.id}/audit-records?limit=${String(AUDIT_PAGE)}`,
      auditRecordsSchema,
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return 'hidden';
    throw error;
  }
}

/** How many of the latest notifications the tenant page shows. */
export const RECENT_NOTIFICATIONS = 10;

/**
 * The tenant's latest notifications. `'hidden'` when the user may not see them (only roles with
 * notification.notifications.read may): the page then leaves the panel out.
 */
export async function notificationsOf(tenant: Tenant): Promise<Notifications | 'hidden'> {
  const notification = await client('notification');
  try {
    return await notification.get(
      apiPath`/tenants/${tenant.id}/notifications?limit=${String(RECENT_NOTIFICATIONS)}`,
      notificationsSchema,
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return 'hidden';
    throw error;
  }
}

/** Whether the user gets those notifications by email; `'hidden'` as for the notifications. */
export async function emailSubscriptionOf(tenant: Tenant): Promise<EmailSubscription | 'hidden'> {
  const notification = await client('notification');
  try {
    return await notification.get(
      apiPath`/tenants/${tenant.id}/email-subscription`,
      emailSubscriptionSchema,
    );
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
    body: { names: role.names, permissions: role.permissions },
    schema: roleSchema,
  });
  if (created === undefined) throw new ApiError(502);
  return created;
}

/**
 * Replaces a tenant role's names and permissions (needs access.roles.manage, and both the old and
 * the new permissions). The access service then tells the services caching its decisions
 * (access.role.changed.v1).
 */
export async function updateRole(tenant: Tenant, roleId: string, role: NewRole): Promise<Role> {
  const access = await client('access');
  const updated = await access.request('PUT', apiPath`/v1/tenants/${tenant.id}/roles/${roleId}`, {
    body: { names: role.names, permissions: role.permissions },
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

const membershipSchema = membersSchema.shape.items.element.omit({ roles: true });

async function membershipsOf(tenant: Tenant): Promise<z.infer<typeof membershipSchema>[]> {
  const tenancy = await client('tenancy');
  const { items } = await tenancy.get(
    apiPath`/tenants/${tenant.id}/members`,
    z.object({ items: z.array(membershipSchema) }),
  );
  return items;
}

/**
 * What to call the tenant's members, by their subject: the name, else the address; undefined when the
 * directory gave neither. The audit trail holds no names (docs/adr/0061).
 */
export async function memberNamesOf(tenant: Tenant): Promise<Map<string, string | undefined>> {
  const members = await membershipsOf(tenant);
  return new Map(members.map((member) => [member.subject, member.name ?? member.email]));
}

/**
 * The tenant's members (tenancy service), each with the roles it holds tenant-wide (access
 * service). Every member may see them (docs/adr/0057).
 */
export async function membersOf(tenant: Tenant): Promise<Members> {
  const [memberships, assignments] = await Promise.all([
    membershipsOf(tenant),
    assignmentsOf(tenant),
  ]);
  return {
    items: memberships.map((member) => ({
      ...member,
      roles: assignments
        .filter((each) => each.subject === member.subject && each.resource === undefined)
        .map((each) => each.role),
    })),
  };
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
 * The tenant's open invitations (tenancy service; needs tenancy.members.manage). Each holds a seat
 * of the plan's member limit until it is accepted, withdrawn or expires (docs/adr/0035).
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
 * tenancy.members.manage), and offers a role the user may give themselves, if one is named. The
 * tenancy service has the notification service email the link before it answers.
 */
export async function invite(tenant: Tenant, invitation: NewInvitation): Promise<void> {
  const tenancy = await client('tenancy', INVITE_TIMEOUT_MS);
  await tenancy.request('POST', apiPath`/tenants/${tenant.id}/invitations`, {
    body: invitation,
    schema: z.object({ id: z.uuid() }),
  });
}

/**
 * Sends an open invitation again: a new one takes its place, with a new link and lifetime, and the
 * old link stops working (docs/adr/0057). The sender must be allowed to give the role it offers.
 */
export async function resendInvitation(
  tenant: Tenant,
  invitationId: string,
  request: InvitationResend,
): Promise<void> {
  const tenancy = await client('tenancy', INVITE_TIMEOUT_MS);
  await tenancy.request('POST', apiPath`/tenants/${tenant.id}/invitations/${invitationId}/resend`, {
    body: request,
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

function isOwner(assignment: Assignment): boolean {
  return (
    assignment.resource === undefined &&
    assignment.role.kind === 'system' &&
    assignment.role.key === 'owner'
  );
}

/**
 * Refuses a change that takes the owner role from the tenant's only owner (409), before any step of
 * it is done: the access service refuses that step, but the ones before it would stay. It stays the
 * one to decide, also when there are more assignments than one page shows.
 */
async function keepOnlyOwner(tenant: Tenant, held: readonly Assignment[]): Promise<void> {
  const own = held.find(isOwner);
  if (own === undefined) return;
  const all = await assignmentsOf(tenant);
  if (all.length >= ASSIGNMENT_PAGE) return;
  if (all.some((each) => isOwner(each) && each.subject !== own.subject)) return;
  throw new ApiError(409, { title: 'Conflict', status: 409, code: 'last-owner' });
}

/**
 * Refuses a change of several steps (403) before its first one: the services refuse each step too,
 * but the ones before it would stay.
 */
async function need(tenant: Tenant, ...permissions: readonly string[]): Promise<void> {
  const held = await permissionsOf(tenant);
  if (!permissions.every((permission) => held.has(permission))) throw new ApiError(403);
}

/**
 * Gives a member another tenant-wide role: the new one first, then the others are taken away, so
 * the member is never left without one. The access service's rules apply to each step: no
 * escalation, nobody becomes an owner (403), and the last owner stays (409). A subject that is not a member is "not found": this
 * route gives roles to members only.
 */
export async function changeMemberRole(
  tenant: Tenant,
  subject: string,
  role: RoleRef,
): Promise<void> {
  await need(tenant, 'access.assignments.manage');
  if (!(await membershipsOf(tenant)).some((member) => member.subject === subject)) {
    throw new ApiError(404);
  }
  const held = (await assignmentsOf(tenant, subject)).filter((each) => each.resource === undefined);
  if (!sameRole(role, { kind: 'system', key: 'owner' })) await keepOnlyOwner(tenant, held);
  if (!held.some((each) => sameRole(each.role, role))) await giveRole(tenant, subject, role);
  for (const each of held.filter((assignment) => !sameRole(assignment.role, role))) {
    await takeAssignment(tenant, each.id);
  }
}

/**
 * Removes a member: first every role it holds in the tenant (access service, under its rules: the
 * last owner stays), then the membership (tenancy service, which refuses while roles are left).
 * The owner role goes last: an owner who leaves needs it to take the others away.
 */
export async function removeMember(tenant: Tenant, subject: string): Promise<void> {
  await need(tenant, 'access.assignments.manage', 'tenancy.members.manage');
  const held = await assignmentsOf(tenant, subject);
  await keepOnlyOwner(tenant, held);
  for (const each of [...held.filter((one) => !isOwner(one)), ...held.filter(isOwner)]) {
    await takeAssignment(tenant, each.id);
  }
  const tenancy = await client('tenancy');
  await tenancy.request('DELETE', apiPath`/tenants/${tenant.id}/members/${subject}`);
}
