import { Router } from 'express';
import Stripe from 'stripe';
import { get } from '../db.js';
import { authenticateToken, AuthRequest } from '../domains/identity/auth.js';
import { AppError } from '../middleware/error.js';
import { Track } from '../types.js';
import { STRIPE_APP_TAG } from '../domains/finance/stripe.service.js';

let stripeClient: Stripe | null = null;
const getStripe = (): Stripe => {
  if (!stripeClient) {
    if (!process.env.STRIPE_SECRET_KEY) {
      throw new Error('STRIPE_SECRET_KEY is required. Set it in .env');
    }
    stripeClient = new Stripe(process.env.STRIPE_SECRET_KEY);
  }
  return stripeClient;
};
const router = Router();

router.post('/sell-direct', authenticateToken, async (req: AuthRequest, res) => {
  const { trackId, price } = req.body;
  
  if (!trackId || !price) {
    throw new AppError('Track ID and price are required', 400);
  }

  const track = await get<Track & { artworkUrl?: string; artistStripeId: string, artistName: string }>(
    'SELECT t.*, CASE WHEN u.payout_enabled = 1 THEN u.stripe_account_id END as artist_stripe_id, u.name as artist_name FROM tracks t JOIN users u ON t.user_id = u.id WHERE t.id = ?',
    [trackId]
  );

  if (!track) {
    throw new AppError('Track not found', 404);
  }

  if (!track.artistStripeId) {
    throw new AppError('Artist has not connected Stripe yet', 400);
  }

  // Fans may pay more than the asking price, never less. The price in the request is only an offer.
  const asking = Number(track.price);
  const offer = Number(price);
  if (!(asking >= 0.5)) throw new AppError('This track is not for sale', 400);
  if (!(offer >= asking) || offer > 10000) throw new AppError(`The minimum price is $${asking.toFixed(2)}`, 400);
  const unitAmount = Math.round(offer * 100);

  // Create Stripe checkout for direct sale
  const session = await getStripe().checkout.sessions.create({
    mode: 'payment',
    line_items: [{
      price_data: {
        currency: 'usd',
        product_data: {
          name: `${track.title} - Digital Download`,
          description: `by ${track.artistName}`,
          ...(track.artworkUrl?.startsWith('https://') ? { images: [track.artworkUrl] } : {})
        },
        unit_amount: unitAmount,
      },
      quantity: 1
    }],
    // Stripe pays the artist their 85% as part of the charge itself. The old flow sent it from the webhook,
    // where a failed transfer was logged and forgotten.
    payment_intent_data: {
      application_fee_amount: Math.round(unitAmount * 0.15),
      transfer_data: { destination: track.artistStripeId },
    },
    success_url: `${process.env.APP_URL}/store/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${process.env.APP_URL}/track/${trackId}`,
    metadata: { 
      trackId: trackId.toString(), 
      userId: req.user!.id,
      type: 'digital_sale',
      settlement: 'connect',
      commissionRate: '0.15',
      app: STRIPE_APP_TAG
    }
  });
  
  res.json({ url: session.url });
});

export default router;
