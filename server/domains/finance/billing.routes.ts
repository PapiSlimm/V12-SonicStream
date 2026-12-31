import { Router } from 'express';
import { authenticateToken, AuthRequest } from '../identity/auth.js';
import { run, get, sqlSince } from '../../db.js';
import { AppError } from '../../middleware/error.js';
import { config } from '../../config.js';
import { StripeService } from './stripe.service.js';
import { DynamicPricingService, PricingContext } from './dynamic-pricing.service.js';

const router = Router();

// Middleware to fail fast if Stripe is unconfigured or dummy keys are in use
router.use((_req, res, next) => {
  if (!config.STRIPE_SECRET_KEY || config.STRIPE_SECRET_KEY.startsWith('dummy') || config.STRIPE_SECRET_KEY.toLowerCase().includes('dummy')) {
    // A clean 503 (not a thrown 500) so the UI can say "billing unavailable" instead of crashing.
    return res.status(503).json({ error: 'billing_unconfigured' });
  }
  next();
});

// ── Dynamic demand score (real) ───────────────────────────────────────────────

async function getDemandScore(artistId: string): Promise<number> {
  // Count bookings in the past 7 days as a demand proxy.
  // Replace with a more sophisticated signal (views, plays, wishlist) as the
  // platform grows.
  const row = await get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM bookings b JOIN artists a ON a.id = b.artist_id
     WHERE a.user_id = ? AND b.created_at > ${sqlSince('7 days')}`,
    [artistId]
  );
  const bookings = Number(row?.count ?? 0);
  // Normalise: 0 bookings = 1.0 (baseline), 10+ bookings = 2.0 (peak surge)
  return Math.min(2.0, 1.0 + bookings / 10);
}

// ── 1. Booking checkout ───────────────────────────────────────────────────────

router.post('/booking/checkout', authenticateToken, async (req: AuthRequest, res) => {
  const { artistId, amount } = req.body; // amount in cents
  if (!Number.isInteger(amount) || amount < 500) throw new AppError('Minimum booking is $5', 400);

  const artist = await get<any>(
    'SELECT id, email, stripe_account_id, payout_enabled, loyalty_score FROM users WHERE id = ?',
    [artistId]
  );
  if (!artist) throw new AppError('Artist not found', 404);

  const demandScore = await getDemandScore(artistId);

  const ctx: PricingContext = {
    userId:        req.user?.id ?? '',
    role:          'buyer',
    demandScore,
    supplyScore:   1.0,
    loyaltyScore:  artist.loyaltyScore ?? 0.5,
    fraudRiskScore: 0.1,
  };

  const feePercentage = DynamicPricingService.calculateMarketplaceFee(ctx);
  const platformFee   = Math.round(amount * feePercentage);

  // Pay the artist directly only once Stripe has cleared their account to receive money.
  const viaConnect = !!artist.stripeAccountId && !!artist.payoutEnabled;

  const session = await StripeService.createCheckoutSession({
    amount,
    currency: 'usd',
    artistStripeAccountId: viaConnect ? artist.stripeAccountId : undefined,
    platformFee,
    productName: 'Artist booking',
    metadata: {
      userId: req.user!.id, artistId: String(artistId), type: 'booking',
      settlement: viaConnect ? 'connect' : 'wallet', platformFeeCents: String(platformFee),
    },
    successUrl: `${config.APP_URL}/booking/success?session_id={CHECKOUT_SESSION_ID}`,
    cancelUrl:  `${config.APP_URL}/booking/cancel`,
  });

  res.json({ url: session.url });
});

// ── 2. Booking success callback ───────────────────────────────────────────────
// Verifies the session directly with Stripe instead of trusting query params.

router.get('/booking/success', authenticateToken, async (req: AuthRequest, res) => {
  const { session_id } = req.query;
  if (!session_id) throw new AppError('Missing session_id', 400);

  // Verify the session directly with Stripe. The authoritative, idempotent
  // ledger write for this booking happens in the Stripe webhook
  // (checkout.session.completed) — NOT here. This return endpoint only confirms
  // payment status back to the user.
  //
  // The previous code called LedgerService.recordTransaction({...}) — a method
  // that does not exist on LedgerService (the real method is
  // createBalancedTransaction with a different entry shape). So this route threw
  // at runtime on every successful booking, AND, had it worked, it would have
  // double-recorded the payment the webhook already books. Both problems go away
  // by letting the webhook be the single source of truth.
  const session = await StripeService.retrieveCheckoutSession(session_id as string);
  const paid = session.payment_status === 'paid' || session.status === 'complete';

  res.json({
    success: paid,
    message: paid ? 'Booking payment confirmed' : 'Payment is still processing',
  });
});

// ── 3. Subscription checkout ──────────────────────────────────────────────────

// Paid tiers × billing cycle → Stripe price ID. Prices live in the dashboard;
// IDs come from env so test and live accounts stay separate.
const PRICE_FOR: Record<string, string | undefined> = {
  star_month:       config.STRIPE_PRICE_STAR_MONTHLY,
  star_year:        config.STRIPE_PRICE_STAR_ANNUAL,
  visionary_month:  config.STRIPE_PRICE_VISIONARY_MONTHLY,
  visionary_year:   config.STRIPE_PRICE_VISIONARY_ANNUAL,
  pro_month:        config.STRIPE_PRICE_PRO_MONTHLY,
  pro_year:         config.STRIPE_PRICE_PRO_ANNUAL,
  enterprise_month: config.STRIPE_PRICE_ENTERPRISE_MONTHLY,
  enterprise_year:  config.STRIPE_PRICE_ENTERPRISE_ANNUAL,
};

router.post('/checkout', authenticateToken, async (req: AuthRequest, res) => {
  const { tier, cycle } = req.body;
  if (!tier) throw new AppError('tier is required', 400);

  // Accept a bare tier (star/visionary/pro/enterprise) + a cycle, and legacy
  // combined keys (pro_monthly/pro_annual) from older callers.
  let bare = String(tier).toLowerCase();
  let cyc = ['year', 'annual', 'annually', 'yr'].includes(String(cycle || '').toLowerCase()) ? 'year' : 'month';
  if (bare.endsWith('_monthly'))      { bare = bare.slice(0, -'_monthly'.length);  cyc = 'month'; }
  else if (bare.endsWith('_annual'))  { bare = bare.slice(0, -'_annual'.length);   cyc = 'year'; }
  else if (bare.endsWith('_month'))   { bare = bare.slice(0, -'_month'.length);    cyc = 'month'; }
  else if (bare.endsWith('_year'))    { bare = bare.slice(0, -'_year'.length);     cyc = 'year'; }

  const priceId = PRICE_FOR[`${bare}_${cyc}`];
  if (!priceId) throw new AppError(`Unknown or unconfigured price for tier: ${tier} (${cyc})`, 400);

  const user = await get<any>('SELECT email, stripe_customer_id, stripe_subscription_id, subscription_status FROM users WHERE id = ?', [req.user!.id]);
  // A second checkout would start a second subscription and bill the member twice.
  if (user?.stripeSubscriptionId && ['active', 'trialing', 'past_due'].includes(user.subscriptionStatus)) {
    throw new AppError('You already have a subscription. Change or cancel it from Manage Billing.', 409);
  }

  const onboarding = !!req.body?.onboarding;
  const session = await StripeService.createSubscriptionCheckoutSession({
    priceId,
    customerEmail: user?.email,
    // db rows are camelCased (snakeToCamel) — reading user.stripe_customer_id was always undefined,
    // so every re-subscribe created a second Stripe customer.
    customerId: user?.stripeCustomerId,
    metadata: { userId: req.user!.id, tier: bare },
    successUrl: onboarding ? `${config.APP_URL}/select-plan?status=activating` : `${config.APP_URL}/dashboard?subscribed=1`,
    cancelUrl: onboarding ? `${config.APP_URL}/select-plan` : `${config.APP_URL}/pricing`,
  });

  res.json({ url: session.url });
});

// ── 3b. Free plan selection — completes onboarding without payment ────────
router.post('/select-free', authenticateToken, async (req: AuthRequest, res) => {
  await run(
    `UPDATE users SET subscription_tier = CASE WHEN COALESCE(founder, 0) = 1 THEN 'pro' ELSE 'free' END, is_pro = COALESCE(founder, 0), onboarded = 1 WHERE id = ?`,
    [req.user!.id]
  );
  res.json({ success: true, tier: 'free' });
});

// ── 4. Stripe Customer Portal ─────────────────────────────────────────────────

// Self-serve billing: update card, download invoices, change billing email, cancel at period end.
// The customer id is resolved from OUR users row (written by the Stripe webhook) — never from the
// client — so a member can only open their own portal. 409 = no billing profile yet (UI → pricing).
// BUG FIXED: this read user.stripe_customer_id, but rows are camelCased, so it ALWAYS answered 404
// and no paying member could ever reach the portal.
const openPortal = async (req: AuthRequest, res: any) => {
  const user = await get<any>('SELECT stripe_customer_id FROM users WHERE id = ?', [req.user!.id]);
  if (!user?.stripeCustomerId) return res.status(409).json({ error: 'no_billing_account' });
  try {
    const portalSession = await StripeService.createBillingPortalSession(
      user.stripeCustomerId,
      `${config.APP_URL}/dashboard?billing=returned`
    );
    res.json({ url: portalSession.url });
  } catch (e: any) {
    console.error('[billing] portal session failed:', e?.message);
    res.status(502).json({ error: 'Could not open the billing portal. Try again shortly.' });
  }
};
router.post('/portal', authenticateToken, openPortal);
router.get('/portal', authenticateToken, openPortal);

// ── 5. Stripe Connect onboarding ──────────────────────────────────────────────

router.post('/connect', authenticateToken, async (req: AuthRequest, res) => {
  const userId = req.user!.id;
  const user = await get<any>('SELECT email, stripe_account_id FROM users WHERE id = ?', [userId]);

  let accountId = user?.stripeAccountId;
  if (!accountId) {
    const account = await StripeService.createConnectAccount(userId, user.email);
    accountId = account.id;
    await run('UPDATE users SET stripe_account_id = ? WHERE id = ?', [accountId, userId]);
  }

  const { url } = await StripeService.createOnboardingLink(accountId, 'dashboard/payouts');
  res.json({ url });
});

router.get('/connect-refresh', authenticateToken, async (req: AuthRequest, res) => {
  const userId = req.user!.id;
  const user = await get<any>('SELECT stripe_account_id FROM users WHERE id = ?', [userId]);
  if (!user?.stripeAccountId) throw new AppError('Connect account not found', 404);
  const { url } = await StripeService.createOnboardingLink(user.stripeAccountId, 'dashboard/payouts');
  res.redirect(url);
});

export default router;
