// Self-serve billing portal: the route must find the member's Stripe customer (rows are camelCased by
// the db layer — the old code read stripe_customer_id and answered 404 for every paying member),
// answer 409 when there is no billing profile, and 503 when Stripe is not configured.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';

const h = vi.hoisted(() => ({
  config: { APP_URL: 'https://v12sonicstream.com', STRIPE_SECRET_KEY: 'sk_test_x' } as Record<string, string>,
  rows: {} as Record<string, any>,
  portal: vi.fn(async (customer: string, returnUrl: string) => ({ url: `https://billing.stripe.com/p/session/${customer}?r=${encodeURIComponent(returnUrl)}` })),
}));

vi.mock('../../../db.js', () => ({ get: vi.fn(async (_sql: string, params: any[]) => h.rows[params[0]]), run: vi.fn(), all: vi.fn(async () => []) }));
vi.mock('../../identity/auth.js', () => ({
  authenticateToken: (req: any, _res: any, next: any) => { req.user = { id: req.headers['x-test-user'] }; next(); },
}));
vi.mock('../../../config.js', () => ({ config: h.config }));
vi.mock('../ledger.service.js', () => ({ LedgerService: {} }));
vi.mock('../dynamic-pricing.service.js', () => ({ DynamicPricingService: {} }));
vi.mock('../stripe.service.js', () => ({ StripeService: { createBillingPortalSession: h.portal, createSubscriptionCheckoutSession: vi.fn() } }));

async function call(user: string) {
  const { default: router } = await import('../billing.routes.js');
  const app = express();
  app.use(express.json());
  app.use('/api/billing', router);
  const srv = app.listen(0);
  const port = (srv.address() as any).port;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/billing/portal`, { method: 'POST', headers: { 'x-test-user': user } });
    const t = await r.text(); let body: any; try { body = JSON.parse(t); } catch { body = { raw: t.slice(0, 300) }; } return { status: r.status, body };
  } finally { srv.close(); }
}

describe('POST /api/billing/portal', () => {
  beforeEach(() => { h.config.STRIPE_SECRET_KEY = 'sk_test_x'; h.portal.mockClear(); });

  it("opens the member's own portal (camelCase row) and returns to the dashboard", async () => {
    h.rows.u1 = { stripeCustomerId: 'cus_123' };
    const r = await call('u1');
    expect(r.status).toBe(200);
    expect(h.portal).toHaveBeenCalledWith('cus_123', 'https://v12sonicstream.com/dashboard?billing=returned');
    expect(r.body.url).toContain('cus_123');
  });

  it('409 when the member has no billing profile (UI sends them to pricing)', async () => {
    h.rows.u2 = { stripeCustomerId: null };
    const r = await call('u2');
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('no_billing_account');
    expect(h.portal).not.toHaveBeenCalled();
  });

  it('503 when Stripe is not configured', async () => {
    h.config.STRIPE_SECRET_KEY = '';
    h.rows.u3 = { stripeCustomerId: 'cus_9' };
    expect((await call('u3')).status).toBe(503);
  });
});
