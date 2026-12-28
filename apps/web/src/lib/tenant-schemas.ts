import { z } from 'zod';

// The patterns follow services/tenancy (TENANT_SLUG) and services/access (ROLE_NAME); the services
// check them again, so a drift refuses input early but never lets anything through.
// Shapes of the tenant data, shared by the backend-for-frontend (which reads the services) and the
// browser (which reads the backend-for-frontend). Tolerant readers: only the fields the pages use.

/** A slug as the tenancy service makes them; anything else is never sent. */
export const TENANT_SLUG = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
/** A role name as the access service accepts it. */
export const ROLE_NAME = /^[a-z][a-z0-9-]{0,62}$/;

export const tenantSchema = z.object({
  id: z.uuid(),
  slug: z.string().regex(TENANT_SLUG),
  // No length limit here: the tenancy service sets none, and a stricter reader would break every page.
  name: z.string(),
});

export const roleSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  permissions: z.array(z.string()),
});

export const rolesSchema = z.object({
  systemRoles: z.array(z.object({ key: z.string(), permissions: z.array(z.string()) })),
  items: z.array(roleSchema),
  /** Every permission of the catalog (packages/contracts), the choice for a tenant's roles. */
  permissions: z.array(z.string()),
});

/** A tenant's plan and usage, as the entitlement service reports them (docs/adr/0019). */
export const entitlementsSchema = z.object({
  plan: z.object({ key: z.string(), name: z.string() }),
  features: z.array(z.string()),
  meters: z.array(
    z.object({
      meter: z.string(),
      // null: unlimited.
      limit: z.number().int().nonnegative().nullable(),
      used: z.number().int().nonnegative(),
    }),
  ),
});

/** A tenant's latest audit records, as the audit service reports them (docs/adr/0020). */
export const auditRecordsSchema = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      type: z.string(),
      subject: z.string().optional(),
      occurredAt: z.iso.datetime(),
      payload: z.record(z.string(), z.unknown()),
    }),
  ),
});

/**
 * A tenant's latest notifications, as the notification service reports them (docs/adr/0021). Read
 * tolerantly: a kind this app has no label for is still shown, with a general one.
 */
export const notificationsSchema = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      kind: z.string(),
      params: z.record(z.string(), z.unknown()),
      occurredAt: z.iso.datetime(),
    }),
  ),
});

/** Whether the user gets the tenant's notifications by email, and at which address. */
export const emailSubscriptionSchema = z.object({
  subscribed: z.boolean(),
  address: z.string().optional(),
  locale: z.string().optional(),
});

/** The languages of the emails: the app's locales. */
export const EMAIL_LOCALES = ['en', 'de'] as const;

/**
 * What the browser may send to subscribe: the language only. The address comes from the user's
 * verified token, and the tenant's name from the tenancy service, never from the browser.
 */
export const emailSubscriptionRequestSchema = z.strictObject({ locale: z.enum(EMAIL_LOCALES) });

/**
 * What the browser may send to create or edit a role (a role is edited as a whole); the access
 * service checks it again. At most 200 permissions, as services/access allows.
 */
export const newRoleSchema = z.strictObject({
  name: z.string().regex(ROLE_NAME),
  permissions: z.array(z.string().min(1).max(200)).min(1).max(200),
});

/** A user's id as the identity provider issues it (Keycloak's `sub`), as the services accept it. */
export const SUBJECT = /^[\x21-\x7e]{1,255}$/;

/** A system role by key, or one of the tenant's roles by id, as the access service names them. */
export const roleRefSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('system'), key: z.string().regex(ROLE_NAME) }),
  z.strictObject({ kind: z.literal('tenant'), roleId: z.uuid() }),
]);

/** One of the access service's assignments, as the members panel needs it. */
export const assignmentSchema = z.object({
  id: z.uuid(),
  subject: z.string(),
  role: roleRefSchema,
  resource: z.object({ type: z.string(), id: z.string() }).optional(),
});

/** A tenant's members, with the roles each holds tenant-wide (docs/adr/0024). */
export const membersSchema = z.object({
  items: z.array(
    z.object({
      subject: z.string(),
      since: z.iso.datetime(),
      roles: z.array(roleRefSchema),
    }),
  ),
});

/** A tenant's open invitations, newest first, as the tenancy service lists them (docs/adr/0035). */
export const invitationsSchema = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      email: z.string(),
      createdAt: z.iso.datetime(),
      expiresAt: z.iso.datetime(),
    }),
  ),
});

/**
 * What the browser may send to invite: the address, and the language of the email (the inviter's
 * own). The tenant's name in the email comes from the tenancy service, never from the browser.
 */
export const newInvitationSchema = z.strictObject({
  email: z.email().max(254),
  locale: z.enum(EMAIL_LOCALES),
});

/** What the browser may send to accept an invitation: the token of its link. */
export const acceptInvitationSchema = z.strictObject({ token: z.string().min(1).max(200) });

/** What the browser may send to change a member's role. */
export const memberRoleSchema = z.strictObject({ role: roleRefSchema });

export type Tenant = z.infer<typeof tenantSchema>;
export type RoleRef = z.infer<typeof roleRefSchema>;
export type Assignment = z.infer<typeof assignmentSchema>;
export type Members = z.infer<typeof membersSchema>;
export type Member = Members['items'][number];
export type Invitations = z.infer<typeof invitationsSchema>;
export type Invitation = Invitations['items'][number];
export type NewInvitation = z.infer<typeof newInvitationSchema>;
export type Role = z.infer<typeof roleSchema>;
export type Roles = z.infer<typeof rolesSchema>;
export type NewRole = z.infer<typeof newRoleSchema>;
export type Entitlements = z.infer<typeof entitlementsSchema>;
export type AuditRecords = z.infer<typeof auditRecordsSchema>;
export type AuditRecord = AuditRecords['items'][number];
export type Notifications = z.infer<typeof notificationsSchema>;
export type TenantNotification = Notifications['items'][number];
export type EmailSubscription = z.infer<typeof emailSubscriptionSchema>;
export type EmailSubscriptionRequest = z.infer<typeof emailSubscriptionRequestSchema>;

/** The query key of a tenant's members, the same on the server (prefetch) and in the browser. */
export function membersQueryKey(tenantSlug: string): readonly ['tenant', string, 'members'] {
  return ['tenant', tenantSlug, 'members'];
}

/** The query key of a tenant's open invitations. */
export function invitationsQueryKey(
  tenantSlug: string,
): readonly ['tenant', string, 'invitations'] {
  return ['tenant', tenantSlug, 'invitations'];
}

/** The query key of a tenant's roles, the same on the server (prefetch) and in the browser. */
export function rolesQueryKey(tenantSlug: string): readonly ['tenant', string, 'roles'] {
  return ['tenant', tenantSlug, 'roles'];
}
