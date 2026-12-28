// The fake payment provider's hosted pages (docs/adr/0037): what a real provider shows on its own
// site, served here only when BILLING_PROVIDER is `fake` (never in production, src/config.ts).
// Checkout has a Pay button; the portal ends the subscription at once. No token: like a provider's
// page, it is reached by the unguessable id in its URL, and it takes no card data.
import { HttpProblem } from '@workspace/http';
import type { Express, Response } from 'express';
import { z } from 'zod';

/** What the pages need of the fake provider (src/infrastructure/fake/fake-provider.ts). */
export interface FakeHostedPages {
  checkout(
    sessionId: string,
  ): { planName: string; amount: number; currency: string; cancelUrl: string } | undefined;
  pay(sessionId: string): Promise<string | undefined>;
  portal(sessionId: string): { returnUrl: string } | undefined;
  endNow(sessionId: string): Promise<string | undefined>;
}

const sessionParams = z.strictObject({ id: z.uuid() });

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** The session id is in the URL: no page sends it on as a Referer. */
function noReferrer(response: Response): Response {
  return response.setHeader('referrer-policy', 'no-referrer');
}

function page(response: Response, title: string, body: string): void {
  noReferrer(response)
    .status(200)
    .type('html')
    .setHeader(
      'content-security-policy',
      // No form-action: browsers apply it to the redirect after the post, back to the web app.
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    )
    .send(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>` +
        `<body><main><p>Fake payment provider: no money is taken.</p>${body}</main></body></html>`,
    );
}

function sessionId(params: unknown): string {
  const parsed = sessionParams.safeParse(params);
  if (!parsed.success) throw new HttpProblem(404);
  return parsed.data.id;
}

export function fakeProviderPages(app: Express, pages: FakeHostedPages): void {
  app.get('/fake-provider/checkout/:id', (request, response) => {
    const id = sessionId(request.params);
    const view = pages.checkout(id);
    if (view === undefined) throw new HttpProblem(404);
    const price = `${(view.amount / 100).toFixed(2)} ${view.currency.toUpperCase()}`;
    page(
      response,
      'Checkout',
      `<h1>${escapeHtml(view.planName)}</h1><p>${escapeHtml(price)} a month</p>` +
        `<form method="post" action="/fake-provider/checkout/${id}/pay"><button type="submit">Pay</button></form>` +
        `<p><a href="${escapeHtml(view.cancelUrl)}">Back without paying</a></p>`,
    );
  });

  app.post('/fake-provider/checkout/:id/pay', async (request, response) => {
    const next = await pages.pay(sessionId(request.params));
    if (next === undefined) throw new HttpProblem(404);
    noReferrer(response).redirect(303, next);
  });

  app.get('/fake-provider/portal/:id', (request, response) => {
    const id = sessionId(request.params);
    const view = pages.portal(id);
    if (view === undefined) throw new HttpProblem(404);
    page(
      response,
      'Billing portal',
      `<h1>Your subscription</h1>` +
        `<form method="post" action="/fake-provider/portal/${id}/end"><button type="submit">End subscription now</button></form>` +
        `<p><a href="${escapeHtml(view.returnUrl)}">Back</a></p>`,
    );
  });

  app.post('/fake-provider/portal/:id/end', async (request, response) => {
    const next = await pages.endNow(sessionId(request.params));
    if (next === undefined) throw new HttpProblem(404);
    noReferrer(response).redirect(303, next);
  });
}
