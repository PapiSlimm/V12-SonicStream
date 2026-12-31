import { Router } from 'express';
import { authenticateToken, AuthRequest } from '../identity/auth.js';
import { z } from 'zod';
import { AppError } from '../../middleware/error.js';
import Stripe from 'stripe';
import { config } from '../../config.js';
import { get } from '../../db.js';
import { Track } from '../../types.js';
import { StripeService, STRIPE_APP_TAG } from './stripe.service.js';

const router = Router();
let stripeClient: Stripe | null = null;
const getStripe = (): Stripe => {
  if (!stripeClient) {
    if (!config.STRIPE_SECRET_KEY) {
      throw new Error('STRIPE_SECRET_KEY is required. Set it in .env');
    }
    stripeClient = new Stripe(config.STRIPE_SECRET_KEY);
  }
  return stripeClient;
};

const purchaseSchema = z.object({
  trackId: z.number(),
});

const checkoutSchema = z.object({
  priceId: z.string(),
  userId: z.string(),
});

router.post('/create-checkout-session', authenticateToken, async (req: AuthRequest, res) => {
  // 1. Check if checkout is for subscription purchasing
  if (req.body && req.body.priceId) {
    const validated = checkoutSchema.parse(req.body);
    const { priceId, userId } = validated;
    if (String(userId) !== String(req.user!.id)) throw new AppError('Checkout owner mismatch', 403);
    const tierMap = Object.entries({
      star: [config.STRIPE_PRICE_STAR_MONTHLY, config.STRIPE_PRICE_STAR_ANNUAL],
      visionary: [config.STRIPE_PRICE_VISIONARY_MONTHLY, config.STRIPE_PRICE_VISIONARY_ANNUAL],
      pro: [config.STRIPE_PRICE_PRO_MONTHLY, config.STRIPE_PRICE_PRO_ANNUAL],
      enterprise: [config.STRIPE_PRICE_ENTERPRISE_MONTHLY, config.STRIPE_PRICE_ENTERPRISE_ANNUAL],
    }).filter(([, prices]) => prices.some(p => p && p === priceId));
    if (tierMap.length !== 1) throw new AppError('Unknown or ambiguous subscription price; use pricing checkout', 400);
    const tier = tierMap[0][0];
    const userRow = await get<any>('SELECT email, stripe_customer_id FROM users WHERE id = ?', [req.user!.id]);

    // Use StripeService to create the subscription checkout session
    const session = await StripeService.createSubscriptionCheckoutSession({
      priceId,
      customerEmail: userRow?.email || req.user?.email,
      customerId: userRow?.stripeCustomerId, // rows are camelCased by the db layer
      metadata: { userId: req.user!.id, tier },
      successUrl: `${config.APP_URL}/dashboard?subscribed=1`,
      cancelUrl: `${config.APP_URL}/pricing`,
    });
    
    res.json({ url: session.url });
    return;
  }

  // 2. Otherwise fall back to the digital track purchase flow
  const validated = purchaseSchema.parse(req.body);
  const { trackId } = validated;

  const track = await get<Track>('SELECT * FROM tracks WHERE id = ?', [trackId]);
  if (!track) throw new AppError('Track not found', 404);
  const price = Number(track.price);
  if (!(price >= 0.5)) throw new AppError('This track is not for sale', 400);

  const session = await getStripe().checkout.sessions.create({
    line_items: [{
      price_data: {
        currency: 'usd',
        product_data: {
          name: track.title,
          description: `Digital download of ${track.title} by ${track.artist}`,
        },
        unit_amount: Math.round(price * 100),
      },
      quantity: 1,
    }],
    mode: 'payment',
    success_url: `${config.APP_URL}/store/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${config.APP_URL}/store`,
    metadata: {
      trackId: track.id.toString(),
      userId: req.user!.id,
      app: STRIPE_APP_TAG,
    }
  });

  res.json({ url: session.url });
});

const subscriptionSchema = z.object({
  tier: z.enum(['star', 'visionary', 'pro']),
});

router.post('/create-subscription-session', authenticateToken, async (req: AuthRequest, res) => {
  const validated = subscriptionSchema.parse(req.body);
  const { tier } = validated;

  const priceId = { star: config.STRIPE_PRICE_STAR_MONTHLY, visionary: config.STRIPE_PRICE_VISIONARY_MONTHLY, pro: config.STRIPE_PRICE_PRO_MONTHLY }[tier];
  if (!priceId) throw new AppError('Subscription price not configured', 503);
  const user = await get<any>('SELECT email, stripe_customer_id FROM users WHERE id = ?', [req.user!.id]);
  const session = await StripeService.createSubscriptionCheckoutSession({
    priceId, customerId: user?.stripeCustomerId, customerEmail: user?.email || req.user?.email,
    metadata: { tier, userId: req.user!.id },
    successUrl: `${config.APP_URL}/dashboard?subscribed=1`, cancelUrl: `${config.APP_URL}/pricing`,
  });

  res.json({ url: session.url });
});

// The webhook that used to live here sat behind express.json(), so it could never verify a signature.
// server/routes/webhooks.ts is the only Stripe webhook.

export default router;
