/**
 * Creator money, end to end, on a real Postgres with really-signed events and a pretend Stripe that honours
 * idempotency keys. Runs in its own throwaway database next to TEST_DATABASE_URL.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import 'express-async-errors';
import Stripe from 'stripe';
import pg from 'pg';
import type { Server } from 'http';

const url = process.env.TEST_DATABASE_URL;
const SECRET = 'whsec_test_secret';
const DAY = 86_400_000;

describe.skipIf(!url)('creator earnings and payouts on Postgres', () => {
  let srv: Server; let base: string; let db: any; let StripeService: any; let PayoutService: any; let runMigrations: any;
  let n = 0; const name = `payouts_${process.pid}_${Date.now()}`;
  /** What the pretend Stripe has done. */
  const transfers = new Map<string, any>(); let sendFails: any = null; let loseReply = false;

  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: url }); await admin.connect(); await admin.query(`CREATE DATABASE ${name}`); await admin.end();
    const own = new URL(url!); own.pathname = `/${name}`;
    Object.assign(process.env, {
      DATABASE_URL: own.toString(), STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: SECRET, APP_URL: 'https://app.test',
      FOUNDER_SEATS: '0', JWT_SECRET: 'x'.repeat(48), JWT_REFRESH_SECRET: 'y'.repeat(48),
    });
    const dbm = await import('../../db.js'); db = dbm.db; await dbm.initDB();
    ({ runMigrations } = await import('../../services/MigrationService.js') as any); await runMigrations();
    ({ StripeService } = await import('../../domains/finance/stripe.service.js'));
    ({ PayoutService } = await import('../../domains/finance/payout.service.js'));
    const app = express();
    app.use('/api/webhooks', (await import('../webhooks.js')).default);
    app.use(express.json());
    app.use('/api/auth', (await import('../../domains/identity/auth.routes.js')).default);
    app.use('/api/payouts', (await import('../../domains/finance/payouts.routes.js')).default);
    app.use('/api/royalties', (await import('../../domains/finance/royalties.routes.js')).default);
    app.use('/api/artist', (await import('../artist.js')).default);
    app.use('/api/marketplace', (await import('../marketplace.js')).default);
    app.use('/api/admin', (await import('../admin.js')).default);
    app.use((err: any, _q: any, res: any, _n: any) => res.status(err.statusCode || 500).json({ error: err.message }));
    srv = app.listen(0); base = `http://127.0.0.1:${(srv.address() as any).port}`;
  }, 120_000);
  afterAll(async () => { srv?.close(); const { closeDB } = await import('../../db.js'); await closeDB(); });

  beforeEach(() => {
    vi.restoreAllMocks(); transfers.clear(); sendFails = null; loseReply = false;
    process.env.PAYOUTS_ENABLED = '1'; delete process.env.PAYOUTS_AUTO_APPROVE; delete process.env.PAYOUT_HOLD_DAYS;
    vi.spyOn(StripeService, 'createTransfer').mockImplementation(async (p: any) => {
      await new Promise(r => setTimeout(r, 15));
      if (sendFails) throw sendFails;
      if (!transfers.has(p.idempotencyKey)) transfers.set(p.idempotencyKey, { id: uniq('tr'), ...p });
      if (loseReply) throw Object.assign(new Error('socket hang up'), { type: 'StripeConnectionError' });
      return transfers.get(p.idempotencyKey);
    });
    vi.spyOn(StripeService, 'findTransfer').mockImplementation(async (g: any) => [...transfers.values()].find(t => t.transferGroup === g) ?? null);
    vi.spyOn(StripeService, 'findSessionByPaymentIntent').mockResolvedValue(null);
    vi.spyOn(StripeService, 'retrieveAccount').mockImplementation(async (id: any) => ({ id, details_submitted: false, payouts_enabled: false }));
  });

  const uniq = (p: string) => `${p}_${Date.now()}_${++n}`;
  const call = async (method: string, path: string, body?: any, token?: string, headers: any = {}) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => ({})) as any };
  };
  const join = async (extra: any = {}) => {
    const r = await call('POST', '/api/auth/register', { email: `${uniq('u')}@example.com`, password: 'correct horse', name: 'Test', ...extra });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return { id: r.body.user.id as string, token: r.body.token as string };
  };
  const creator = async (ready = true) => {
    const c = await join({ userType: 'artist' });
    if (ready) await db.run('UPDATE users SET stripe_account_id = ?, payout_enabled = 1 WHERE id = ?', [uniq('acct'), c.id]);
    return c;
  };
  const admin = async () => { const a = await join(); await db.run("UPDATE users SET user_type = 'admin' WHERE id = ?", [a.id]); return a; };
  const hook = async (type: string, object: any, id = uniq('evt')) => {
    const payload = JSON.stringify({ id, object: 'event', type, data: { object } });
    const header = new Stripe('sk_test_x').webhooks.generateTestHeaderString({ payload, secret: SECRET });
    return (await fetch(`${base}/api/webhooks/stripe`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': header }, body: payload })).status;
  };
  /** A paid store order. ageDays decides whether it has cleared. */
  const sell = async (seller: string, dollars: number, ageDays = 30, rate = 0.15) => {
    const session = { id: uniq('cs'), mode: 'payment', payment_status: 'paid', amount_total: dollars * 100, payment_intent: uniq('pi'), metadata: { app: 'sonicstream', orderType: 'store_order', userId: 'buyer' } };
    const fee = Math.round(dollars * rate * 100) / 100;
    await db.run(
      `INSERT INTO bst_sales (product_id, seller_id, buyer_id, amount, seller_revenue, platform_revenue, stripe_session_id, status, quantity, commission_rate, settlement, created_at)
       VALUES ('p', ?, 'buyer', ?, ?, ?, ?, 'pending', 1, ?, 'platform', ?)`, [seller, dollars, dollars - fee, fee, session.id, rate, new Date(Date.now() - ageDays * DAY)]);
    expect(await hook('checkout.session.completed', session)).toBe(200);
    return session;
  };
  const sum = async (token: string) => (await call('GET', '/api/payouts/summary', undefined, token)).body;
  const ask = (token: string, amount: number, headers = {}) => call('POST', '/api/payouts/request', { amount }, token, headers);
  const payout = (id: string) => db.get('SELECT * FROM payouts WHERE id = ?', [id]);

  describe('earning', () => {
    it('a store sale reaches the wallet at 85%, clears after the hold, and a repeated event adds nothing', async () => {
      const c = await creator();
      const s = await sell(c.id, 100, 1); await sell(c.id, 40);
      expect(await sum(c.token)).toMatchObject({ enabled: true, availableCents: 3400, pendingCents: 8500, heldCents: 0, minimumCents: 1000 });
      expect(await hook('checkout.session.completed', s)).toBe(200);
      expect(await sum(c.token)).toMatchObject({ availableCents: 3400, pendingCents: 8500 });
      expect((await call('GET', '/api/royalties/balance', undefined, c.token)).body).toEqual({ balance: 34, pending: 85, held: 0 });
      expect((await call('GET', '/api/royalties/entries', undefined, c.token)).body.map((e: any) => e.status).sort()).toEqual(['cleared', 'clearing']);
      const e = (await call('GET', '/api/artist/earnings', undefined, c.token)).body; expect(e, JSON.stringify(e)).toMatchObject({ balance: 34, pending: 85 });
    });

    it('a wallet-settled booking counts, and a sale Stripe already paid out through Connect does not', async () => {
      const c = await creator(); const buyer = await join();
      const track = (await db.run("INSERT INTO tracks (title, user_id, price) VALUES ('T', ?, 10)", [c.id])).lastID;
      const direct = { id: uniq('cs'), mode: 'payment', payment_status: 'paid', amount_total: 1000, payment_intent: uniq('pi') };
      expect(await hook('checkout.session.completed', { ...direct, metadata: { app: 'sonicstream', trackId: String(track), userId: buyer.id, type: 'digital_sale', commissionRate: '0.15' } })).toBe(200);
      expect(await sum(c.token)).toMatchObject({ availableCents: 0, pendingCents: 0 });
      expect(await hook('checkout.session.completed', { ...direct, id: uniq('cs'), payment_intent: uniq('pi'), metadata: { app: 'sonicstream', trackId: String(track), userId: buyer.id } })).toBe(200);
      expect((await sum(c.token)).pendingCents).toBe(850);
      expect(await hook('checkout.session.completed', { ...direct, id: uniq('cs'), amount_total: 20000, metadata: { app: 'sonicstream', type: 'booking', artistId: c.id, userId: buyer.id } })).toBe(200);
      expect((await sum(c.token)).pendingCents).toBeGreaterThan(850 + 14000);
    });

    it('old sales are owed to the creator, except where Stripe may already have paid them', async () => {
      const plain = await creator(false), linked = await creator();
      for (const c of [plain, linked]) await db.run("INSERT INTO bst_sales (product_id, seller_id, amount, seller_revenue, stripe_session_id, status, created_at) VALUES ('p', ?, 20, 17, ?, 'completed', ?)", [c.id, uniq('cs'), new Date(Date.now() - 60 * DAY)]);
      await runMigrations(); await runMigrations();
      expect((await sum(plain.token)).availableCents).toBe(1700);
      expect((await sum(linked.token)).availableCents).toBe(0);
    });
  });

  describe('asking for money', () => {
    it('is off by default, and says so without touching the balance', async () => {
      const c = await creator(); await sell(c.id, 100);
      delete process.env.PAYOUTS_ENABLED;
      expect((await ask(c.token, 50)).status).toBe(503);
      expect((await call('POST', '/api/payouts/connect', {}, c.token)).status).toBe(503);
      expect(await sum(c.token)).toMatchObject({ enabled: false, availableCents: 8500 });
    });

    it('needs a sign-in, a finished Stripe account, the minimum, whole cents and enough cleared money', async () => {
      expect((await ask('', 50)).status).toBe(401);
      const fresh = await creator(false); await sell(fresh.id, 100);
      expect((await ask(fresh.token, 50)).status).toBe(409);
      await db.run('UPDATE users SET stripe_account_id = ? WHERE id = ?', [uniq('acct'), fresh.id]);
      expect((await ask(fresh.token, 50)).status).toBe(409);
      vi.mocked(StripeService.retrieveAccount).mockImplementation(async (id: any) => ({ id, details_submitted: true, payouts_enabled: true, capabilities: { transfers: 'active' } }));
      expect((await ask(fresh.token, 50)).status).toBe(200); // finished on Stripe: noticed without any webhook
      const c = await creator(); await sell(c.id, 100); await sell(c.id, 500, 1);
      expect([(await ask(c.token, 9.99)).status, (await ask(c.token, 10.005)).status, (await ask(c.token, 85.01)).status, (await ask(c.token, -5)).status !== 200]).toEqual([400, 400, 400, true]);
      expect((await sum(c.token)).availableCents).toBe(8500);
    });

    it('ten requests at once through all three doors spend the money once', async () => {
      const c = await creator(); await sell(c.id, 100);
      const rs = await Promise.all(Array.from({ length: 10 }, (_, i) =>
        i % 3 === 0 ? ask(c.token, 85) : i % 3 === 1 ? call('POST', '/api/artist/withdraw', { amount: 85 }, c.token) : call('POST', '/api/marketplace/vendor/payouts', { amount: 85 }, c.token)));
      expect(rs.filter(r => r.status === 200).length, JSON.stringify(rs)).toBe(1);
      expect(rs.filter(r => r.status === 400).length).toBe(9);
      expect((await sum(c.token)).availableCents).toBe(0);
      expect((await db.all('SELECT id FROM payouts WHERE user_id = ?', [c.id])).length).toBe(1);
    });

    it('the same button press sent five times is one payout', async () => {
      const c = await creator(); await sell(c.id, 100);
      const rs = await Promise.all(Array.from({ length: 5 }, () => ask(c.token, 20, { 'idempotency-key': 'press-1' })));
      expect(new Set(rs.map(r => r.body.id)).size).toBe(1);
      expect((await sum(c.token)).availableCents).toBe(6500);
    });

    it('a creator sees only their own payouts, and an admin-set users.balance cannot be withdrawn', async () => {
      const c = await creator(), other = await creator(); await sell(c.id, 100); await ask(c.token, 20);
      expect((await call('GET', '/api/payouts', undefined, other.token)).body).toEqual([]);
      await db.run('UPDATE users SET balance = 1000 WHERE id = ?', [other.id]);
      expect((await ask(other.token, 100)).status).toBe(400);
    });
  });

  describe('sending money', () => {
    const pending = async (dollars = 50) => { const c = await creator(); await sell(c.id, 100); const r = await ask(c.token, dollars); expect(r.status).toBe(200); return { c, id: r.body.id as string }; };
    const act = (id: string, action: string, token: string, extra = {}) => call('POST', `/api/admin/process-payout/${id}`, { action, ...extra }, token);

    it('only an admin can send, and five approvals at once make one transfer of the exact cents', async () => {
      const { c, id } = await pending(); const a = await admin();
      expect((await act(id, 'complete', c.token)).status).toBe(403);
      const codes = (await Promise.all(Array.from({ length: 5 }, () => act(id, 'complete', a.token)))).map(r => r.status).sort();
      expect(codes).toEqual([200, 409, 409, 409, 409]);
      expect(transfers.size).toBe(1);
      const u = await db.get('SELECT stripe_account_id FROM users WHERE id = ?', [c.id]);
      expect([...transfers.values()][0]).toMatchObject({ amount: 5000, destination: u.stripeAccountId, transferGroup: id });
      expect(await payout(id)).toMatchObject({ status: 'completed', stripeTransferId: [...transfers.values()][0].id });
      expect((await act(id, 'reject', a.token)).status).toBe(409); // a sent payout cannot also be given back
      expect((await sum(c.token)).availableCents).toBe(3500);
    });

    it('approve and reject racing each other: the money is sent or returned, never both', async () => {
      for (let i = 0; i < 5; i++) {
        const { c, id } = await pending(); const a = await admin(); transfers.clear();
        await Promise.all([act(id, 'complete', a.token), act(id, 'reject', a.token)]);
        expect((await sum(c.token)).availableCents).toBe(transfers.size ? 3500 : 8500);
      }
    });

    it('a rejection returns the money exactly once', async () => {
      const { c, id } = await pending(); const a = await admin();
      expect((await Promise.all([1, 2, 3].map(() => act(id, 'reject', a.token)))).map(r => r.status).sort()).toEqual([200, 409, 409]);
      expect((await sum(c.token)).availableCents).toBe(8500);
    });

    it('a refusal by Stripe returns the money; a low platform balance keeps the payout waiting', async () => {
      const { c, id } = await pending(); const a = await admin();
      sendFails = Object.assign(new Error('Insufficient funds'), { type: 'StripeInvalidRequestError', code: 'balance_insufficient' });
      expect((await act(id, 'complete', a.token)).body.status).toBe('pending');
      expect((await sum(c.token)).availableCents).toBe(3500);
      sendFails = Object.assign(new Error('No such destination'), { type: 'StripeInvalidRequestError' });
      expect((await act(id, 'complete', a.token)).body).toEqual({ success: false, status: 'failed' });
      expect((await sum(c.token)).availableCents).toBe(8500);
      expect(new Set(vi.mocked(StripeService.createTransfer).mock.calls.map((x: any) => x[0].idempotencyKey)).size).toBe(2);
    });

    it('a lost reply does not pay twice or refund: the payout waits, then finds its transfer', async () => {
      const { c, id } = await pending(); const a = await admin(); loseReply = true;
      expect((await act(id, 'complete', a.token)).body.status).toBe('processing');
      expect((await act(id, 'reject', a.token)).status).toBe(409);
      loseReply = false;
      await Promise.all([PayoutService.reconcile(0), PayoutService.reconcile(0)]);
      expect(transfers.size).toBe(1);
      expect((await payout(id)).status).toBe('completed');
      expect((await sum(c.token)).availableCents).toBe(3500);
    });

    it('a request that never reached Stripe is sent on the next check; a transfer.created event settles one too', async () => {
      const one = await pending(), two = await pending(); const a = await admin();
      sendFails = Object.assign(new Error('timeout'), { type: 'StripeConnectionError' });
      await act(one.id, 'complete', a.token); await act(two.id, 'complete', a.token);
      expect(await hook('transfer.created', { id: 'tr_hook', metadata: { app: 'sonicstream', payoutId: two.id } })).toBe(200);
      expect((await payout(two.id)).status).toBe('completed');
      sendFails = null; await PayoutService.reconcile(0);
      expect((await payout(one.id)).status).toBe('completed');
      expect(transfers.size).toBe(1);
    });

    it('a transfer Stripe reverses goes back to the wallet once', async () => {
      const { c, id } = await pending(); const a = await admin(); await act(id, 'complete', a.token);
      const t = { id: 'tr_x', amount_reversed: 2000, metadata: { app: 'sonicstream', payoutId: id } };
      await hook('transfer.reversed', t); await hook('transfer.reversed', t);
      expect((await sum(c.token)).availableCents).toBe(5500);
      await hook('transfer.reversed', { ...t, amount_reversed: 5000 });
      expect((await sum(c.token)).availableCents).toBe(8500);
      expect((await payout(id)).status).toBe('reversed');
    });

    it('can be set to send without an admin', async () => {
      process.env.PAYOUTS_AUTO_APPROVE = '1';
      const c = await creator(); await sell(c.id, 100);
      expect((await ask(c.token, 50)).body.status).toBe('completed');
      expect(transfers.size).toBe(1);
    });

    it('an old-style request is never reported as paid without a payment reference', async () => {
      const c = await creator(), a = await admin();
      for (const id of ['old1', 'old2']) await db.run("INSERT INTO payouts (id, user_id, amount, status) VALUES (?, ?, 25, 'pending')", [id, c.id]);
      expect((await act('old1', 'complete', a.token)).status).toBe(409);
      expect((await act('old1', 'complete', a.token, { externalReference: 'check 104' })).status).toBe(200);
      expect((await act('old2', 'reject', a.token)).status).toBe(200);
      expect((await sum(c.token)).availableCents).toBe(2500);
      expect(transfers.size).toBe(0);
    });
  });

  describe('refunds and disputes', () => {
    const charge = (s: any, refunded: number) => ({ id: uniq('ch'), amount: s.amount_total, amount_refunded: refunded, payment_intent: s.payment_intent });

    it('takes back the creator share as refunds grow, once each, and locks the download when it is all refunded', async () => {
      const c = await creator(); const s = await sell(c.id, 100);
      const half = charge(s, 5000);
      expect(await hook('charge.refunded', half)).toBe(200); expect(await hook('charge.refunded', half)).toBe(200);
      expect((await sum(c.token)).availableCents).toBe(4250);
      expect((await db.get('SELECT status FROM bst_sales WHERE stripe_session_id = ?', [s.id])).status).toBe('completed');
      await hook('charge.refunded', charge(s, 10000)); await hook('charge.refunded', half); // the smaller one arrives late
      expect((await sum(c.token)).availableCents).toBe(0);
      expect((await db.get('SELECT status FROM bst_sales WHERE stripe_session_id = ?', [s.id])).status).toBe('refunded');
    });

    it('a refund while still clearing leaves cleared money alone; after a withdrawal it becomes a debt new sales repay', async () => {
      const c = await creator(); await sell(c.id, 100); const recent = await sell(c.id, 50, 1);
      await hook('charge.refunded', charge(recent, 5000));
      expect(await sum(c.token)).toMatchObject({ availableCents: 8500, pendingCents: 0 });
      const d = await creator(); const s = await sell(d.id, 100); await ask(d.token, 85);
      await hook('charge.refunded', charge(s, 10000));
      expect((await sum(d.token)).availableCents).toBe(-8500);
      await sell(d.id, 200);
      expect((await sum(d.token)).availableCents).toBe(8500);
      expect((await ask(d.token, 90)).status).toBe(400);
    });

    it('a dispute holds the money; winning releases it, losing keeps it, in any order and once', async () => {
      const c = await creator(); const won = await sell(c.id, 100), lost = await sell(c.id, 100);
      const d1 = { id: uniq('dp'), amount: 10000, payment_intent: won.payment_intent, status: 'needs_response' };
      const d2 = { id: uniq('dp'), amount: 10000, payment_intent: lost.payment_intent, status: 'lost' };
      await hook('charge.dispute.created', d1); await hook('charge.dispute.created', d1);
      expect(await sum(c.token)).toMatchObject({ availableCents: 8500, heldCents: 8500 });
      expect((await ask(c.token, 100)).status).toBe(400);
      await hook('charge.dispute.closed', { ...d1, status: 'won' }); await hook('charge.dispute.closed', { ...d1, status: 'won' });
      expect(await sum(c.token)).toMatchObject({ availableCents: 17000, heldCents: 0 });
      await hook('charge.dispute.closed', d2); await hook('charge.dispute.created', { ...d2, status: 'needs_response' });
      expect(await sum(c.token)).toMatchObject({ availableCents: 8500, heldCents: 0 });
      await hook('charge.refunded', charge(lost, 10000)); // already taken by the dispute
      expect((await sum(c.token)).availableCents).toBe(8500);
    });

    it('a withdrawal and a refund at the same moment never both take the same money', async () => {
      for (let i = 0; i < 5; i++) {
        const c = await creator(); const s = await sell(c.id, 100);
        const [r] = await Promise.all([ask(c.token, 85), hook('charge.refunded', charge(s, 10000))]);
        expect((await sum(c.token)).availableCents).toBe(r.status === 200 ? -8500 : 0);
      }
    });

    it("ignores another app's refund, and looks up a sale from before payments were recorded", async () => {
      expect(await hook('charge.refunded', { amount: 1000, amount_refunded: 1000, payment_intent: 'pi_foreign' })).toBe(200);
      const c = await creator(); const s = await sell(c.id, 100);
      await db.run('DELETE FROM creator_payments WHERE payment_intent = ?', [s.payment_intent]);
      vi.mocked(StripeService.findSessionByPaymentIntent).mockResolvedValue(s as any);
      await hook('charge.refunded', charge(s, 10000));
      expect((await sum(c.token)).availableCents).toBe(0);
    });
  });

  it('two onboarding clicks end with one Stripe account on file', async () => {
    const c = await creator(false);
    vi.spyOn(StripeService, 'createConnectAccount').mockImplementation(async (id: any) => ({ id: `acct_${id}` }));
    const link = vi.spyOn(StripeService, 'createOnboardingLink').mockResolvedValue({ url: 'https://connect.stripe.com/x' });
    const rs = await Promise.all([1, 2].map(() => call('POST', '/api/payouts/connect', {}, c.token)));
    expect(rs.map(r => r.body.url)).toEqual(['https://connect.stripe.com/x', 'https://connect.stripe.com/x']);
    expect(new Set(link.mock.calls.map((x: any) => x[0])).size).toBe(1);
  });
});
