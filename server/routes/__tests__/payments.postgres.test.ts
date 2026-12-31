/**
 * Joining and paying, end to end, on a real Postgres with the real migrations and really-signed Stripe events.
 * Mocks are what let these bugs through: snake_case reads, unquoted aliases and missing columns all "passed".
 *
 * Runs only when TEST_DATABASE_URL points at a disposable database (CI provides one).
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import 'express-async-errors';
import Stripe from 'stripe';
import type { Server } from 'http';

const url = process.env.TEST_DATABASE_URL;
const SECRET = 'whsec_test_secret';

const sent = vi.hoisted(() => [] as { to: string; subject: string; html: string }[]);
vi.mock('../../domains/social/notification.service.js', async (orig) => ({
  ...(await orig<any>()),
  sendEmail: vi.fn(async (to: string, subject: string, html: string) => { sent.push({ to, subject, html }); return { success: true }; }),
}));

describe.skipIf(!url)('joining and paying on Postgres', () => {
  let srv: Server; let base: string; let db: any; let StripeService: any;
  let n = 0;

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: url, STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: SECRET,
      STRIPE_PRICE_PRO_MONTHLY: 'price_pro', STRIPE_PRICE_STAR_MONTHLY: 'price_star', APP_URL: 'https://app.test',
      FOUNDER_SEATS: '0', JWT_SECRET: 'x'.repeat(48), JWT_REFRESH_SECRET: 'y'.repeat(48),
    });
    ({ db } = await import('../../db.js'));
    const { initDB } = await import('../../db.js');
    await initDB();
    const { runMigrations } = await import('../../services/MigrationService.js') as any;
    await runMigrations();
    ({ StripeService } = await import('../../domains/finance/stripe.service.js'));

    const app = express();
    app.use('/api/webhooks', (await import('../webhooks.js')).default);
    app.use(express.json());
    app.use('/api/auth', (await import('../../domains/identity/auth.routes.js')).default);
    app.use('/api/billing', (await import('../../domains/finance/billing.routes.js')).default);
    app.use('/api/payouts', (await import('../../domains/finance/payouts.routes.js')).default);
    app.use('/api/bookings', (await import('../../domains/events/bookings.routes.js')).default);
    app.use('/api/admin', (await import('../admin.js')).default);
    app.use('/api/rss', (await import('../rss.js')).default);
    app.use('/api/playlists', (await import('../../domains/music/playlists.routes.js')).default);
    app.use('/api/site-builder', (await import('../sitebuilder.js')).default);
    app.use('/api/affiliates', (await import('../affiliates.js')).default);
    app.use('/api', (await import('../platform.js')).default);
    app.use((err: any, _q: any, res: any, _n: any) => res.status(err.statusCode || 500).json({ error: err.message }));
    srv = app.listen(0);
    base = `http://127.0.0.1:${(srv.address() as any).port}`;
  }, 120_000);

  afterAll(() => { srv?.close(); });
  beforeEach(() => { sent.length = 0; vi.restoreAllMocks(); });

  const uniq = (p: string) => `${p}_${Date.now()}_${++n}`;
  const call = async (method: string, path: string, body?: any, token?: string) => {
    const r = await fetch(base + path, {
      method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json().catch(() => ({})) as any };
  };
  const join = async (extra: any = {}) => {
    const email = `${uniq('user')}@example.com`;
    const r = await call('POST', '/api/auth/register', { email, password: 'correct horse', name: 'Test', ...extra });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return { id: r.body.user.id as string, token: r.body.token as string, email, user: r.body.user };
  };
  const hook = async (type: string, object: any, opts: { id?: string; secret?: string } = {}) => {
    const payload = JSON.stringify({ id: opts.id ?? uniq('evt'), object: 'event', type, data: { object } });
    const header = new Stripe('sk_test_x').webhooks.generateTestHeaderString({ payload, secret: opts.secret ?? SECRET });
    const r = await fetch(`${base}/api/webhooks/stripe`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': header }, body: payload });
    return { status: r.status, body: await r.json().catch(() => ({})) as any };
  };
  const paid = (metadata: any, extra: any = {}) => ({
    id: uniq('cs'), mode: 'payment', payment_status: 'paid', amount_total: 1000, metadata: { app: 'sonicstream', ...metadata }, ...extra,
  });
  const user = (id: string) => db.get('SELECT * FROM users WHERE id = ?', [id]);
  const wallet = async (id: string) => Number((await db.get(`SELECT COALESCE(SUM(amount), 0) AS n FROM ledger_entries WHERE user_id = ?`, [id])).n);

  describe('joining', () => {
    it('a new member joins, picks Free, comes back and signs in', async () => {
      const m = await join();
      expect(m.user.onboarded).toBe(0);
      expect((await call('POST', '/api/billing/select-free', {}, m.token)).status).toBe(200);
      const back = await call('POST', '/api/auth/login', { email: m.email.toUpperCase(), password: 'correct horse' });
      expect(back.status).toBe(200);
      expect(back.body.user).toMatchObject({ id: m.id, onboarded: 1, subscriptionTier: 'free' });
      expect(sent.some(e => e.to === m.email && /Confirm/.test(e.subject))).toBe(true);
    });

    it('while founder seats last a new member gets Pro free, and keeps it after buying and cancelling', async () => {
      const taken = Number((await db.get('SELECT COUNT(*) AS n FROM users WHERE founder = 1')).n);
      process.env.FOUNDER_SEATS = String(taken + 1);
      try {
        const m = await join();
        expect(m.user).toMatchObject({ subscriptionTier: 'pro', onboarded: 1 });
        expect((await join()).user.subscriptionTier).toBe('free'); // that was the last seat
        await call('POST', '/api/billing/select-free', {}, m.token);
        expect((await user(m.id)).subscriptionTier).toBe('pro');
        const sub = uniq('sub'), customer = uniq('cus');
        await db.run("UPDATE users SET subscription_tier = 'enterprise', stripe_subscription_id = ?, stripe_customer_id = ? WHERE id = ?", [sub, customer, m.id]);
        expect((await hook('customer.subscription.deleted', { id: sub, customer, metadata: { app: 'sonicstream', userId: m.id } })).status).toBe(200);
        expect((await user(m.id)).subscriptionTier).toBe('pro');
      } finally { process.env.FOUNDER_SEATS = '0'; }
    });

    it('every member type offered on the form is kept', async () => {
      for (const userType of ['creator', 'artist', 'organizer', 'business', 'church']) {
        expect((await join({ userType })).user.userType).toBe(userType);
      }
      expect((await join({ userType: 'admin' })).user.userType).toBe('creator');
    });

    it('a forgotten password can be reset once, by email only', async () => {
      const m = await join();
      expect((await call('POST', '/api/auth/forgot-password', { email: 'nobody@example.com' })).body).toEqual({ success: true });
      expect((await call('POST', '/api/auth/forgot-password', { email: m.email })).body).toEqual({ success: true });
      await vi.waitFor(() => expect(sent.some(e => /Reset/.test(e.subject))).toBe(true));
      const token = decodeURIComponent(sent.find(e => /Reset/.test(e.subject))!.html.match(/token=([^"]+)"/)![1]);

      expect((await call('GET', '/api/auth/me', undefined, token)).status).toBe(403); // not a login token
      const r = await call('POST', '/api/auth/reset-password', { token, password: 'brand new pass' });
      expect(r.status).toBe(200);
      expect((await call('GET', '/api/auth/me', undefined, r.body.token)).status).toBe(200);
      expect((await call('POST', '/api/auth/reset-password', { token, password: 'second use!!' })).status).toBe(400);
      expect((await call('POST', '/api/auth/login', { email: m.email, password: 'correct horse' })).status).toBe(401);
      expect((await call('POST', '/api/auth/login', { email: m.email, password: 'brand new pass' })).status).toBe(200);
    });

    it('an old account without a password cannot be taken over by registering its email', async () => {
      const id = uniq('old'); const email = `${id}@example.com`;
      await db.run(`INSERT INTO users (id, email, name, user_type) VALUES (?, ?, 'Old', 'admin')`, [id, email]);
      const r = await call('POST', '/api/auth/register', { email, password: 'attacker pass' });
      expect(r.status).toBe(409);
      expect((await user(id)).password).toBeNull();
      expect(sent.map(e => e.to)).toContain(email);
    });

    it('credits the referrer when someone joins, and pays commission once when they subscribe', async () => {
      const aff = await join(); const code = uniq('ref').slice(-20);
      expect((await call('POST', '/api/affiliates/register', { code: code.toUpperCase() }, aff.token)).status).toBe(201);
      const friend = await join({ ref: code.toUpperCase() });
      expect((await call('GET', '/api/affiliates/account', undefined, aff.token)).body).toMatchObject({ registered: true, referralCount: 1 });

      const session = paid({ userId: friend.id, tier: 'pro' }, { mode: 'subscription', customer: uniq('cus'), subscription: uniq('sub'), amount_total: 9900 });
      expect((await hook('checkout.session.completed', session)).status).toBe(200);
      expect((await hook('checkout.session.completed', session)).status).toBe(200); // a second, different event
      expect((await call('GET', '/api/affiliates/account', undefined, aff.token)).body.earningsCents).toBe(1980);
    });
  });

  describe('webhook delivery', () => {
    it('rejects a forged signature and records nothing', async () => {
      const m = await join(); const id = uniq('evt');
      expect((await hook('checkout.session.completed', paid({ userId: m.id, tier: 'pro' }, { mode: 'subscription' }), { id, secret: 'whsec_wrong' })).status).toBe(400);
      expect((await user(m.id)).isPro).toBe(0);
      expect(await db.get('SELECT id FROM stripe_events WHERE id = ?', [id])).toBeUndefined();
    });

    it('rejects an unsigned event and a replayed old one, and accepts the same event signed now', async () => {
      const m = await join(); const id = uniq('evt');
      const payload = JSON.stringify({ id, object: 'event', type: 'checkout.session.completed', data: { object: paid({ userId: m.id, tier: 'pro' }, { mode: 'subscription' }) } });
      const send = async (headers: Record<string, string>) => (await fetch(`${base}/api/webhooks/stripe`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: payload })).status;
      const sign = (timestamp?: number) => new Stripe('sk_test_x').webhooks.generateTestHeaderString({ payload, secret: SECRET, timestamp });
      expect(await send({})).toBe(400);
      expect(await send({ 'stripe-signature': '' })).toBe(400);
      expect(await send({ 'stripe-signature': sign(Math.floor(Date.now() / 1000) - 3600) })).toBe(400);
      expect((await user(m.id)).isPro).toBe(0);
      expect(await db.get('SELECT id FROM stripe_events WHERE id = ?', [id])).toBeUndefined();
      expect(await send({ 'stripe-signature': sign() })).toBe(200);
      expect((await user(m.id)).isPro).toBe(1);
      const secret = process.env.STRIPE_WEBHOOK_SECRET;
      try { delete process.env.STRIPE_WEBHOOK_SECRET; expect(await send({ 'stripe-signature': sign() })).toBe(400); } finally { process.env.STRIPE_WEBHOOK_SECRET = secret; }
    });

    it('retries a failed event to success, then treats it as a duplicate', async () => {
      const id = uniq('evt'); const late = uniq('late');
      const session = paid({ userId: late, tier: 'star' }, { mode: 'subscription', customer: uniq('cus'), subscription: uniq('sub') });
      expect((await hook('checkout.session.completed', session, { id })).status).toBe(500);
      await db.run(`INSERT INTO users (id, email) VALUES (?, ?)`, [late, `${late}@example.com`]);
      expect((await hook('checkout.session.completed', session, { id })).body).toEqual({ received: true });
      expect((await user(late)).subscriptionTier).toBe('star');
      expect((await hook('checkout.session.completed', session, { id })).body.duplicate).toBe(true);
    });

    it('processes one event once under simultaneous delivery', async () => {
      const buyer = await join(); const artist = await join(); const id = uniq('evt');
      const s = paid({ userId: buyer.id, artistId: artist.id, type: 'booking' });
      const codes = (await Promise.all([1, 2, 3, 4].map(() => hook('checkout.session.completed', s, { id })))).map(r => r.status);
      expect(codes.filter(c => c !== 200 && c !== 409)).toEqual([]);
      expect((await db.all('SELECT id FROM ledger_transactions WHERE stripe_session_id = ?', [s.id])).length).toBe(1);
    });

    it("ignores another V12 app's checkout on the shared Stripe account", async () => {
      const m = await join();
      const foreign = { ...paid({ userId: m.id, tier: 'pro' }, { mode: 'subscription' }), metadata: { userId: m.id, tier: 'pro' } };
      expect((await hook('checkout.session.completed', foreign)).status).toBe(200);
      expect((await user(m.id)).isPro).toBe(0);
    });
  });

  describe('subscriptions', () => {
    it('subscribe → upgrade → failed card → cancel', async () => {
      const m = await join(); const customer = uniq('cus'); const sub = uniq('sub');
      await hook('checkout.session.completed', paid({ userId: m.id, tier: 'star' }, { mode: 'subscription', customer, subscription: sub }));
      expect(await user(m.id)).toMatchObject({ subscriptionTier: 'star', isPro: 1, onboarded: 1, stripeCustomerId: customer, stripeSubscriptionId: sub });
      expect((await call('POST', '/api/billing/checkout', { tier: 'pro' }, m.token)).status).toBe(409); // no double billing

      const body = (status: string, price: string) => ({ id: sub, customer, status, metadata: { tier: 'star' }, items: { data: [{ price: { id: price }, current_period_end: 1900000000 }] } });
      expect((await hook('customer.subscription.updated', body('active', 'price_pro'))).status).toBe(200);
      expect(await user(m.id)).toMatchObject({ subscriptionTier: 'pro', isPro: 1 });
      expect((await user(m.id)).subscriptionPeriodEnd).toBeTruthy();

      await hook('invoice.payment_failed', { customer, attempt_count: 1, parent: { subscription_details: { subscription: sub } } });
      expect((await user(m.id)).subscriptionStatus).toBe('past_due');

      await hook('customer.subscription.deleted', { ...body('canceled', 'price_pro'), id: 'sub_someone_elses_old_one' });
      expect((await user(m.id)).subscriptionTier).toBe('pro');
      expect((await hook('customer.subscription.deleted', body('canceled', 'price_pro'))).status).toBe(200);
      expect(await user(m.id)).toMatchObject({ subscriptionTier: 'free', isPro: 0, stripeSubscriptionId: null });
    });

    it('an unpaid first invoice grants nothing', async () => {
      const m = await join(); const customer = uniq('cus');
      await db.run('UPDATE users SET stripe_customer_id = ? WHERE id = ?', [customer, m.id]);
      await hook('customer.subscription.created', { id: uniq('sub'), customer, status: 'incomplete', items: { data: [{ price: { id: 'price_pro' } }] } });
      expect((await user(m.id)).isPro).toBe(0);
    });
  });

  describe('purchases', () => {
    const track = async (owner: string) => (await db.run(`INSERT INTO tracks (user_id, title, price, file_url, status) VALUES (?, 'Song', 5, 'https://cdn.test/a.mp3', 'live')`, [owner])).lastID;

    it('a track download unlocks only after payment, and only for the buyer', async () => {
      const seller = await join(); const buyer = await join(); const other = await join();
      const id = await track(seller.id); const s = paid({ userId: buyer.id, trackId: String(id) }, { payment_status: 'unpaid' });
      const get = (t: string) => call('GET', `/api/digital/download/x/${id}`, undefined, t);
      expect((await hook('checkout.session.completed', s)).status).toBe(200);
      expect((await get(buyer.token)).status).toBe(402);
      expect((await hook('checkout.session.async_payment_succeeded', { ...s, payment_status: 'paid' })).status).toBe(200);
      expect((await get(buyer.token)).status).toBe(200);
      expect((await get(other.token)).status).toBe(402);
      expect(await db.get('SELECT * FROM bst_sales WHERE stripe_session_id = ?', [s.id])).toMatchObject({ sellerId: seller.id, amount: 10, sellerRevenue: 8.5, status: 'completed' });
    });

    it('opening a store checkout without paying does not unlock the download', async () => {
      const seller = await join(); const buyer = await join(); const id = await track(seller.id); const cs = uniq('cs');
      await db.run(`INSERT INTO bst_sales (product_id, seller_id, buyer_id, track_id, amount, stripe_session_id, status) VALUES (?, ?, ?, ?, 5, ?, 'pending')`, [String(id), seller.id, buyer.id, id, cs]);
      expect((await call('GET', `/api/digital/download/x/${id}`, undefined, buyer.token)).status).toBe(402);
      await hook('checkout.session.completed', { ...paid({ userId: buyer.id, orderType: 'store_order' }), id: cs });
      expect((await call('GET', `/api/digital/download/x/${id}`, undefined, buyer.token)).status).toBe(200);
    });

    it('a digital product with no file is seen only by its seller and cannot be bought; the file reaches buyers only', async () => {
      const seller = await join(); const buyer = await join();
      await db.run('UPDATE users SET name = ? WHERE id = ?', ['CK', seller.id]);
      const made = await call('POST', '/api/products', { name: 'Beat', price: 44, type: 'digital_download' }, seller.token);
      const { id } = made.body;
      const listed = async (t?: string) => (await call('GET', '/api/products', undefined, t)).body.find((p: any) => p.id === id);
      expect(await listed()).toBeUndefined();
      expect(await listed(buyer.token)).toBeUndefined();
      expect(await listed(seller.token)).toMatchObject({ needsFile: true, sellerName: 'CK', reviewCount: 0 });

      await db.run(`UPDATE bst_products SET file_url = 'https://files.test/secret.wav', file_name = 'beat.wav' WHERE id = ?`, [id]);
      const open = await listed();
      expect(open).toMatchObject({ needsFile: false, name: 'Beat' });
      expect(JSON.stringify(open)).not.toContain('secret.wav');
      expect((await call('GET', `/api/products/${id}/download`, undefined, buyer.token)).status).toBe(403);
      await db.run(`INSERT INTO bst_sales (product_id, seller_id, buyer_id, amount, stripe_session_id, status) VALUES (?, ?, ?, 44, ?, 'completed')`, [id, seller.id, buyer.id, uniq('cs')]);
      expect((await call('GET', `/api/products/${id}/download`, undefined, buyer.token)).body.links).toMatchObject([{ title: 'beat.wav', url: 'https://files.test/secret.wav' }]);
    });

    it('a print order is fulfilled without crediting the buyer', async () => {
      const m = await join(); const s = paid({ userId: m.id, orderType: 'print_order', printFileName: 'a.pdf' }, { amount_total: 1700 });
      expect((await hook('checkout.session.completed', s)).status).toBe(200);
      expect((await db.get('SELECT status FROM printorders WHERE paymentintentid = ?', [s.id])).status).toBe('processing');
      expect(await wallet(m.id)).toBe(0);
    });

    it('an event ticket is recorded and stock goes down once', async () => {
      const m = await join();
      const ev = (await db.run(`INSERT INTO events (title, price, tickets_available) VALUES ('Gig', 10, 5)`)).lastID;
      const s = paid({ userId: m.id, orderType: 'event_ticket', eventId: String(ev), tickets: '2' }, { amount_total: 2000 });
      expect((await hook('checkout.session.completed', s)).status).toBe(200);
      expect((await hook('checkout.session.completed', s)).status).toBe(200);
      expect((await db.get('SELECT tickets_available FROM events WHERE id = ?', [ev])).ticketsAvailable).toBe(3);
      expect((await db.all('SELECT id FROM event_sales WHERE event_id = ?', [ev])).length).toBe(1);
    });

    it('a Connect-settled booking does not also credit the artist wallet', async () => {
      const buyer = await join(); const artist = await join();
      expect((await hook('checkout.session.completed', paid({ userId: buyer.id, artistId: artist.id, type: 'booking', settlement: 'connect', platformFeeCents: '100' }))).status).toBe(200);
      expect(await wallet(artist.id)).toBe(0);
    });
  });

  describe('bookings', () => {
    it('a deposit credits the artist only after Stripe confirms it', async () => {
      const artist = await join({ userType: 'artist' }); const buyer = await join(); const stranger = await join();
      const a = (await db.run(`INSERT INTO artists (user_id, name, price) VALUES (?, 'DJ', 400)`, [artist.id])).lastID;
      const b = (await db.run(`INSERT INTO bookings (artist_id, user_id, customer_name, total_amount, deposit_amount, status, payment_status) VALUES (?, ?, 'B', 400, 200, 'confirmed', 'pending')`, [a, buyer.id])).lastID;
      const create = vi.spyOn(StripeService, 'createCheckoutSession').mockResolvedValue({ url: 'https://checkout.stripe.com/x' } as any);

      expect((await call('POST', `/api/bookings/${b}/deposit/pay`, {}, stranger.token)).status).toBe(403);
      expect((await call('POST', `/api/bookings/${b}/deposit/pay`, {}, buyer.token)).body.url).toContain('checkout.stripe.com');
      expect(await wallet(artist.id)).toBe(0);
      const args: any = create.mock.calls[0][0];
      expect(args.amount).toBe(20000);

      expect((await hook('checkout.session.completed', paid(args.metadata, { amount_total: 20000 }))).status).toBe(200);
      expect(await wallet(artist.id)).toBe(200);
      expect(await db.get('SELECT * FROM bookings WHERE id = ?', [b])).toMatchObject({ status: 'scheduled', paymentStatus: 'deposit_paid' });

      expect((await call('POST', `/api/bookings/${b}/contract`, { terms: 't' }, artist.token)).status).toBe(200);
      expect((await call('POST', `/api/bookings/${b}/contract/sign`, {}, stranger.token)).status).toBe(403);
      const signed = await call('POST', `/api/bookings/${b}/contract/sign`, {}, buyer.token);
      expect(signed.status, JSON.stringify(signed.body)).toBe(200);
      expect((await call('GET', `/api/bookings/${b}/invoice`, undefined, stranger.token)).status).toBe(403);
      expect((await call('PUT', `/api/bookings/${b}/status`, { status: 'completed' }, buyer.token)).status).toBe(403);
    });

    it('booking checkout prices demand on Postgres', async () => {
      const artist = await join(); const buyer = await join();
      vi.spyOn(StripeService, 'createCheckoutSession').mockResolvedValue({ url: 'https://checkout.stripe.com/y' } as any);
      const r = await call('POST', '/api/billing/booking/checkout', { artistId: artist.id, amount: 5000 }, buyer.token);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    });
  });

  describe('services members open every day', () => {
    it('a free founder can open Site Studio, and an ordinary free member cannot', async () => {
      const m = await join();
      expect((await call('GET', '/api/site-builder/sites', undefined, m.token)).status).toBe(403);
      await db.run("UPDATE users SET founder = 1, subscription_tier = 'pro', subscription_status = 'active' WHERE id = ?", [m.id]);
      expect((await call('GET', '/api/site-builder/sites', undefined, m.token)).status).toBe(200);
    });

    it('the countdown is real and stops at zero', async () => {
      const taken = Number((await db.get('SELECT COUNT(*) AS n FROM users WHERE founder = 1')).n);
      process.env.FOUNDER_SEATS = String(taken + 1);
      try {
        expect((await call('GET', '/api/founders')).body).toEqual({ total: taken + 1, left: 1 });
        const last = await join(); const late = await join();
        expect([last.user.subscriptionTier, late.user.subscriptionTier, late.user.onboarded]).toEqual(['pro', 'free', 0]);
        expect((await call('GET', '/api/founders')).body.left).toBe(0);
      } finally { process.env.FOUNDER_SEATS = '0'; }
    });

    it('an owner gets full access only after confirming the address', async () => {
      const { promoteOwners } = await import('../../domains/identity/founders.js');
      const m = await join(); process.env.OWNER_EMAILS = m.email.toUpperCase();
      try {
        await promoteOwners();
        expect((await user(m.id)).userType).not.toBe('admin');
        const token = (await db.get('SELECT email_verify_token AS t FROM users WHERE id = ?', [m.id])).t;
        await call('POST', '/api/auth/verify-email', { token });
        expect(await user(m.id)).toMatchObject({ userType: 'admin', subscriptionTier: 'enterprise' });
      } finally { delete process.env.OWNER_EMAILS; }
    });

    it('visitors can read the news wall', async () => {
      const m = await join(); const title = uniq('Tee');
      await call('POST', '/api/rss/product', { title, content: 'x', price: 5 }, m.token);
      const wall = await call('GET', '/api/rss');
      expect(wall.status).toBe(200);
      const item = wall.body.find((f: any) => f.title.includes(title));
      expect(item.createdAt).toBeTruthy();
      expect((await call('POST', `/api/rss/share/${item.id}`, undefined, m.token)).status).toBe(200);
    });

    it('a private playlist is only for its people, and its owner can delete it', async () => {
      const a = await join(); const b = await join();
      const { id } = (await call('POST', '/api/playlists', { title: 'Mine', isPublic: false }, a.token)).body;
      expect((await call('GET', `/api/playlists/${id}`)).status).toBe(404);
      expect((await call('GET', `/api/playlists/${id}`, undefined, b.token)).status).toBe(404);
      expect((await call('GET', `/api/playlists/${id}`, undefined, a.token)).status).toBe(200);
      expect((await call('DELETE', `/api/playlists/${id}`, undefined, b.token)).status).toBe(404);
      expect((await call('DELETE', `/api/playlists/${id}`, undefined, a.token)).status).toBe(200);
    });

    it('a member can list themselves, be booked once per slot, and accept', async () => {
      const dj = await join(); const buyer = await join();
      await db.run('UPDATE users SET is_pro = 1 WHERE id = ?', [buyer.id]);
      const { id } = (await call('PUT', '/api/bookings/listing', { name: 'DJ Test', genre: 'DJ', location: 'Macon', bio: '', price: 400, hours: 2 }, dj.token)).body;
      const ask = { artistId: id, customerName: 'B', customerEmail: buyer.email, startTime: '2030-01-01T20:00:00.000Z', endTime: '2030-01-01T22:00:00.000Z' };
      expect((await call('POST', '/api/bookings/bookings', ask, dj.token)).status).toBeGreaterThanOrEqual(400);
      const made = await call('POST', '/api/bookings/bookings', ask, buyer.token);
      expect(made.status, JSON.stringify(made.body)).toBe(200);
      expect(made.body.totalAmount).toBe(400);
      expect((await call('POST', '/api/bookings/bookings', ask, buyer.token)).status).toBe(409);
      expect((await call('GET', '/api/bookings/artist/bookings', undefined, dj.token)).body).toHaveLength(1);
      expect((await call('POST', `/api/bookings/${made.body.id}/confirm`, undefined, dj.token)).status).toBe(200);
      expect((await call('GET', '/api/bookings/my-bookings', undefined, buyer.token)).body[0]).toMatchObject({ status: 'confirmed', artistName: 'DJ Test' });
    });
  });
});
