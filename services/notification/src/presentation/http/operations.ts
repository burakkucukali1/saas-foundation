// The HTTP contract: one entry per operation, used for the routes and for openapi.json.
// Deny by default (docs/adr/0013): every operation requires a valid access token (Bearer, from
// Keycloak; docs/adr/0009) and names the permission it needs. The access service decides whether the
// caller holds it in the tenant of the path; the database keeps tenants apart as well (row-level
// security, docs/adr/0010). Notifications are written from events, never over HTTP (docs/adr/0021).
// The exceptions: `serviceOperations` names no permission: only the tenancy service's own token
// may send an invitation email, whose link is stored nowhere, or queue a welcome email
// (docs/adr/0034, 0035, 0039, 0048). `accountOperations` name none either: a user asks for something
// about their own account, which no role of a tenant decides (docs/adr/0050). `linkOperations` need no
// access token: the signed token of an email's link says whose subscription it ends (docs/adr/0069).
import type { ApiInfo, ApiOperation } from '@workspace/http';
import { z } from 'zod';
import { NOTIFICATIONS_READ } from '../../application/notifications.ts';
import { LOCALES, PAGE_SIZE } from '../../domain/notification.ts';

export const API_INFO: ApiInfo = {
  title: 'notification service',
  version: '0.1.0',
  description:
    "The tenant's notifications, and its members' wish to get them by email at their verified address.",
};

const key = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/);

export const notificationSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    id: z.uuid().describe('The id of the event it is of'),
    kind: z.literal('plan-changed'),
    params: z.strictObject({ plan: key, previousPlan: key }),
    occurredAt: z.iso.datetime(),
  }),
  z.strictObject({
    id: z.uuid().describe('The id of the event it is of'),
    kind: z.literal('limit-reached'),
    params: z.strictObject({ meter: key, limit: z.number().int().nonnegative() }),
    occurredAt: z.iso.datetime(),
  }),
]);

export const notificationsSchema = z.strictObject({ items: z.array(notificationSchema) });

export const emailSubscriptionSchema = z.discriminatedUnion('subscribed', [
  z.strictObject({ subscribed: z.literal(false) }),
  z.strictObject({
    subscribed: z.literal(true),
    address: z.string().describe('The verified address the emails go to'),
    locale: z.enum(LOCALES),
  }),
]);

// PostgreSQL text cannot store NUL characters, and a line break has no place in a name.
const tenantName = z
  .string()
  .min(1)
  .max(200)
  .regex(/^\P{Cc}*$/u, 'must not contain control characters')
  .refine((value) => value.trim() !== '', 'must not be blank');

export const subscribeBody = z.strictObject({
  locale: z.enum(LOCALES).describe('The language of the emails'),
  tenantName: tenantName.describe('How the emails name the tenant'),
});

/** All of a tenant's data is the tenant's; its id leads the path (docs/adr/0010). */
export const tenantParams = z.strictObject({ tenantId: z.uuid() });

export const listNotificationsQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(PAGE_SIZE.max).default(PAGE_SIZE.default),
});

const PERMISSION = NOTIFICATIONS_READ;

export const notificationOperations = [
  {
    operationId: 'listNotifications',
    method: 'get',
    path: '/tenants/:tenantId/notifications',
    summary: "The tenant's notifications, newest first",
    params: tenantParams,
    query: listNotificationsQuery,
    responses: { 200: { description: 'The notifications', schema: notificationsSchema } },
    permission: PERMISSION,
  },
  {
    operationId: 'getEmailSubscription',
    method: 'get',
    path: '/tenants/:tenantId/email-subscription',
    summary: "Whether the caller gets the tenant's notifications by email",
    params: tenantParams,
    responses: { 200: { description: 'The subscription', schema: emailSubscriptionSchema } },
    permission: PERMISSION,
  },
  {
    operationId: 'subscribeByEmail',
    method: 'put',
    path: '/tenants/:tenantId/email-subscription',
    summary: "Get the tenant's notifications by email, at the token's verified address",
    params: tenantParams,
    body: subscribeBody,
    responses: { 200: { description: 'The subscription', schema: emailSubscriptionSchema } },
    problems: [422],
    permission: PERMISSION,
  },
  {
    operationId: 'unsubscribeByEmail',
    method: 'delete',
    path: '/tenants/:tenantId/email-subscription',
    summary: "Stop the tenant's notifications by email; emails not sent yet are dropped",
    params: tenantParams,
    responses: { 204: { description: 'Unsubscribed (also when there was no subscription)' } },
    permission: PERMISSION,
  },
] as const satisfies readonly ApiOperation[];

/** What the link in an email allows, without a sign-in: to end that one subscription, nothing else. */
export const linkOperations = [
  {
    operationId: 'unsubscribeByLink',
    method: 'post',
    path: '/unsubscribes',
    summary:
      "Stop a tenant's notifications by email with the signed token of a link in one of them; no access token",
    body: z.strictObject({
      token: z
        .string()
        .min(1)
        .max(1000)
        .regex(/^[A-Za-z0-9_.-]+$/),
    }),
    responses: { 204: { description: 'Unsubscribed (also when there was no subscription)' } },
    problems: [422],
  },
] as const satisfies readonly ApiOperation[];

/** What a signed-in user asks for about their own account: the token says whose. */
export const accountOperations = [
  {
    operationId: 'requestPasswordResetEmail',
    method: 'post',
    path: '/me/password-reset-emails',
    summary:
      'Have the identity provider email the caller a link to choose a new password, at their verified address; at most one a minute and five a day',
    body: z.strictObject({
      locale: z.enum(LOCALES).describe('The language the caller uses the app in, for the record'),
    }),
    responses: { 204: { description: 'The email was sent' } },
    problems: [403, 422, 429, 503],
    authenticated: true,
  },
] as const satisfies readonly ApiOperation[];

/**
 * An email that invites someone to the tenant (docs/adr/0035). The link holds the invitation's
 * secret; it is an http(s) URL without spaces or line breaks.
 */
export const invitationEmailBody = z.strictObject({
  to: z.email().max(254),
  locale: z.enum(LOCALES),
  tenantName,
  acceptUrl: z
    .url({ protocol: /^https?$/ })
    .max(2000)
    .regex(/^\S+$/, 'must not contain spaces'),
  expiresAt: z.iso.datetime(),
});

/** The email that welcomes the owner of a tenant they made for themselves (docs/adr/0039). */
export const welcomeEmailBody = z.strictObject({
  to: z.email().max(254),
  locale: z.enum(LOCALES),
  tenantName,
});

/**
 * Operations only another service may call, with its own identity (docs/adr/0034): each handler
 * checks the calling service, and every other caller gets 403, users included. They name no
 * permission, so the access service is not asked.
 */
export const serviceOperations = [
  {
    operationId: 'sendInvitationEmail',
    method: 'post',
    path: '/tenants/:tenantId/invitation-emails',
    summary:
      "Send an invitation's email now, storing neither its address nor its link (the tenancy service's own token only)",
    params: tenantParams,
    body: invitationEmailBody,
    responses: { 204: { description: 'The mail server took the email' } },
    problems: [403, 503],
  },
  {
    operationId: 'sendWelcomeEmail',
    method: 'post',
    path: '/tenants/:tenantId/welcome-emails',
    summary:
      "Queue the email that welcomes the owner of a tenant they made for themselves (the tenancy service's own token only)",
    params: tenantParams,
    body: welcomeEmailBody,
    responses: { 204: { description: 'The email is queued' } },
    problems: [403],
  },
] as const satisfies readonly ApiOperation[];
