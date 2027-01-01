import { z } from 'zod';
import { LOCALES } from '../i18n/locales.ts';

// The patterns follow services/tenancy (TENANT_SLUG) and services/access (ROLE_KEY); the services
// check them again, so a drift refuses input early but never lets anything through.
// Shapes of the tenant data, shared by the backend-for-frontend (which reads the services) and the
// browser (which reads the backend-for-frontend). Tolerant readers: only the fields the pages use.

/** A slug as the tenancy service makes them; anything else is never sent. */
export const TENANT_SLUG = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
/** A system role's key as the access service accepts it. */
const ROLE_KEY = /^[a-z][a-z0-9-]{0,62}$/;
/** The longest name of a role. */
export const MAX_ROLE_NAME = 63;

export const tenantSchema = z.object({
  id: z.uuid(),
  slug: z.string().regex(TENANT_SLUG),
  // No length limit here: the tenancy service sets none, and a stricter reader would break every page.
  name: z.string(),
});

/** What people call a role, by language (docs/adr/0060); one can be missing when a language is new. */
const roleNamesSchema = z.record(z.string(), z.string());

export const roleSchema = z.object({
  id: z.uuid(),
  key: z.string(),
  names: roleNamesSchema,
  permissions: z.array(z.string()),
});

export const rolesSchema = z.object({
  systemRoles: z.array(
    z.object({ key: z.string(), names: roleNamesSchema, permissions: z.array(z.string()) }),
  ),
  items: z.array(roleSchema),
  /** Every permission of the catalog (packages/contracts), the choice for a tenant's roles. */
  permissions: z.array(z.string()),
});

/**
 * Everything the user may do in a tenant, as the access service answers (docs/adr/0057): what the
 * pages show follows it, and each service still checks every request itself.
 */
export const permissionsSchema = z.object({ permissions: z.array(z.string()) });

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
export const EMAIL_LOCALES = ['en', 'de', 'tr'] as const;

/**
 * What the browser may send to subscribe: the language only. The address comes from the user's
 * verified token, and the tenant's name from the tenancy service, never from the browser.
 */
export const emailSubscriptionRequestSchema = z.strictObject({ locale: z.enum(EMAIL_LOCALES) });

/**
 * What the browser may send to create or edit a role (a role is edited as a whole); the access
 * service checks it again. At most 190 permissions, as services/access allows.
 */
export const newRoleSchema = z.strictObject({
  // Every language of the app, and no other.
  names: z.record(z.enum(LOCALES), z.string().trim().min(1).max(MAX_ROLE_NAME)),
  permissions: z.array(z.string().min(1).max(200)).min(1).max(190),
});

/** A user's id as the identity provider issues it (Keycloak's `sub`), as the services accept it. */
export const SUBJECT = /^[\x21-\x7e]{1,255}$/;

/** A system role by key, or one of the tenant's roles by id, as the access service names them. */
export const roleRefSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('system'), key: z.string().regex(ROLE_KEY) }),
  z.strictObject({ kind: z.literal('tenant'), roleId: z.uuid() }),
]);

/** One of the access service's assignments, as the members panel needs it. */
export const assignmentSchema = z.object({
  id: z.uuid(),
  subject: z.string(),
  role: roleRefSchema,
  resource: z.object({ type: z.string(), id: z.string() }).optional(),
});

/**
 * A tenant's members, with the roles each holds tenant-wide (docs/adr/0024). The name and the address
 * come from Keycloak through the tenancy service; both can be absent (docs/adr/0052).
 */
export const membersSchema = z.object({
  items: z.array(
    z.object({
      subject: z.string(),
      since: z.iso.datetime(),
      name: z.string().optional(),
      email: z.string().optional(),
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
      /** The role offered; absent: none. */
      role: roleRefSchema.optional(),
    }),
  ),
});

/**
 * What the browser may send to invite: the address, the language of the email (the inviter's own),
 * and the role to offer, which the access service must allow the inviter to give (docs/adr/0052). The tenant's name in the email comes from the tenancy service, never from the browser.
 */
export const newInvitationSchema = z.strictObject({
  email: z.email().max(254),
  locale: z.enum(EMAIL_LOCALES),
  role: roleRefSchema.optional(),
});

/** What the browser may send to send an invitation again: the language of the new email. */
export const invitationResendSchema = z.strictObject({ locale: z.enum(EMAIL_LOCALES) });

/**
 * What the browser may send to make a tenant for the signed-in user (docs/adr/0039): its slug and
 * name, and the language of the welcome email (the user's own). The owner is the user of the
 * session, never a value from the browser; the tenancy service checks everything again.
 */
export const newTenantSchema = z.strictObject({
  slug: z.string().regex(TENANT_SLUG),
  name: z
    .string()
    .min(1)
    .max(200)
    .regex(/^\P{Cc}*$/u)
    .refine((value) => value.trim() !== ''),
  locale: z.enum(EMAIL_LOCALES),
});

/** What the browser may send to accept an invitation: the token of its link. */
export const acceptInvitationSchema = z.strictObject({ token: z.string().min(1).max(200) });

/** What the browser may send to change a member's role. */
export const memberRoleSchema = z.strictObject({ role: roleRefSchema });

/**
 * A tenant's subscription and the plans it can buy, as the billing service reports them
 * (docs/adr/0037). `provider` is null where no payment provider is configured: nothing can be
 * bought then. A status this app has no label for is still shown, with its key.
 */
export const billingSchema = z.object({
  provider: z.string().nullable(),
  plans: z.array(z.object({ key: z.string(), name: z.string() })),
  subscription: z
    .object({
      plan: z.string().nullable(),
      status: z.string(),
      cancelAtPeriodEnd: z.boolean(),
      currentPeriodEnd: z.iso.datetime().nullable(),
    })
    .nullable(),
});

const PAGE_HOSTS_WITHOUT_TLS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * A hosted page of the payment provider, where the browser goes to pay or to manage the
 * subscription. https only (plain http on this machine, for the fake provider): never a
 * `javascript:` or other URL the browser would run.
 */
export const hostedPageSchema = z.object({
  url: z.url({ protocol: /^https?$/ }).refine((value) => {
    const url = new URL(value);
    return url.protocol === 'https:' || PAGE_HOSTS_WITHOUT_TLS.has(url.hostname);
  }),
});

/** A plan key as the billing service names them; the service checks it against its catalog. */
export const BILLING_PLAN_KEY = /^[a-z][a-z0-9-]{0,62}$/;

/**
 * What the browser may ask for: a checkout page for a plan, or the provider's portal. The page to
 * come back to is the tenant's billing page, which the backend-for-frontend sets, never the browser.
 */
export const hostedPageRequestSchema = z.discriminatedUnion('page', [
  z.strictObject({ page: z.literal('checkout'), plan: z.string().regex(BILLING_PLAN_KEY) }),
  z.strictObject({ page: z.literal('portal') }),
]);

/** Whether the tenant could buy a plan now: the sidebar's offer (docs/adr/0051). */
export const upgradeSchema = z.object({ available: z.boolean() });

/** What the browser may send to end the subscription at the end of its period, or to keep it. */
export const subscriptionRenewalSchema = z.strictObject({ cancelAtPeriodEnd: z.boolean() });

export type Billing = z.infer<typeof billingSchema>;
export type Upgrade = z.infer<typeof upgradeSchema>;
export type HostedPage = z.infer<typeof hostedPageSchema>;
export type HostedPageRequest = z.infer<typeof hostedPageRequestSchema>;

export type Tenant = z.infer<typeof tenantSchema>;
export type RoleRef = z.infer<typeof roleRefSchema>;
export type Assignment = z.infer<typeof assignmentSchema>;
export type Members = z.infer<typeof membersSchema>;
export type Member = Members['items'][number];
export type Invitations = z.infer<typeof invitationsSchema>;
export type Invitation = Invitations['items'][number];
export type NewInvitation = z.infer<typeof newInvitationSchema>;
export type InvitationResend = z.infer<typeof invitationResendSchema>;
export type NewTenant = z.infer<typeof newTenantSchema>;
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
