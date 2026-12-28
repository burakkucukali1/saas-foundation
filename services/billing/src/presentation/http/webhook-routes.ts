// The payment provider's webhook endpoint (docs/adr/0037): POST /webhooks/<provider>. No access
// token: the provider signs each delivery, and the use case lets the adapter verify that signature
// over the exact bytes of the body, which is why the route reads it unparsed (rawBodyRoutes).
// Every verified delivery is answered 200, also one billing does not need, so the provider stops
// retrying it; only a refused signature (400) or a failure (500) makes it deliver again.
import { HttpProblem, rawBody } from '@workspace/http';
import type { Logger } from '@workspace/logger';
import type { Express } from 'express';
import type { BillingUseCases } from '../../application/billing.ts';
import { WebhookSignatureError } from '../../application/provider.ts';
import { correlationId } from './handlers.ts';

/** Providers send events of a few kilobytes; this leaves room and still bounds what is read. */
export const WEBHOOK_BODY_LIMIT = '256kb';

export interface WebhookRouteOptions {
  readonly provider: { readonly name: string; readonly signatureHeader: string };
  readonly billing: BillingUseCases;
  readonly logger: Logger;
}

export function webhookPath(provider: string): string {
  return `/webhooks/${provider}`;
}

export function webhookRoutes(app: Express, options: WebhookRouteOptions): void {
  const { provider, billing, logger } = options;
  app.post(webhookPath(provider.name), rawBody(WEBHOOK_BODY_LIMIT), async (request, response) => {
    const body: unknown = request.body;
    if (!Buffer.isBuffer(body)) throw new HttpProblem(400);
    const outcome = await billing
      .receiveWebhook(body, request.get(provider.signatureHeader), correlationId())
      .catch((error: unknown) => {
        if (error instanceof WebhookSignatureError) {
          throw new HttpProblem(400, { detail: error.message });
        }
        throw error;
      });
    // The outcome only: never the body, which names the provider's customer.
    if (outcome === 'unknown-customer') {
      logger.warn({ provider: provider.name }, 'webhook for a customer billing does not know');
    } else {
      logger.info({ provider: provider.name, outcome }, 'webhook received');
    }
    response.json({ received: true });
  });
}
