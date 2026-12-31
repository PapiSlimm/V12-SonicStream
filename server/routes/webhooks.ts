import express, { Router } from 'express';
import { db, sqlSince } from '../db.js';
import { StripeService, STRIPE_APP_TAG } from '../domains/finance/stripe.service.js';
import { LedgerService } from '../domains/finance/ledger.service.js';
import { PricingService } from '../domains/finance/pricing.service.js';
import { notifyEcosystem } from '../ecosystem/hub.js';
import { eventBus, EVENTS } from '../services/EventBus.js';
import { notify } from '../domains/social/notification.service.js';
import { stripeWebhookErrors, paymentFailures } from '../monitoring.js';
import { LedgerTransactionType } from '../types.js';
import { applyDispute, applyRefund, getWallet, rememberPayment } from '../domains/finance/creator-wallet.service.js';
import { PayoutService } from '../domains/finance/payout.service.js';

/**
 * The ONLY Stripe webhook. Register exactly one endpoint in Stripe:
 *   https://<APP_URL>/api/webhooks/stripe      (events: STRIPE_WEBHOOK_EVENTS in stripe.service.ts)
 *
 * Rules every handler here must keep:
 *  1. Idempotent. A failed event is retried by Stripe and runs again from the top.
 *  2. Rows are camelCased by the db layer (row.stripeAccountId, never row.stripe_account_id).
 *  3. The Stripe account is shared with the other V12 apps, and Stripe sends every app's events to every
 *     endpoint. Checkout sessions not tagged app=sonicstream are someone else's money: ignore them.
 */
const router = Router();

// stripe_events.processed
const IN_PROGRESS = 0;
const DONE = 1;
const FAILED = -1;

type Claim = 'claimed' | 'duplicate' | 'busy';

/** Atomically take ownership of an event. Only one delivery can hold it at a time. */
async function claimEvent(id: string, type: string): Promise<Claim> {
  const fresh = await db.run(
    'INSERT INTO stripe_events (id, type) VALUES (?, ?) ON CONFLICT (id) DO NOTHING',
    [id, type]
  );
  if ((fresh?.changes ?? 0) === 1) return 'claimed';

  // Seen before. Take it over if the last attempt failed, or died without finishing (deploy/crash).
  const retry = await db.run(
    `UPDATE stripe_events SET processed = ${IN_PROGRESS}, created_at = CURRENT_TIMESTAMP
     WHERE id = ? AND (processed = ${FAILED} OR (processed = ${IN_PROGRESS} AND created_at < ${sqlSince('10 minutes')}))`,
    [id]
  );
  if ((retry?.changes ?? 0) === 1) return 'claimed';

  const row = await db.get<{ processed: number }>('SELECT processed FROM stripe_events WHERE id = ?', [id]);
  return row?.processed === DONE ? 'duplicate' : 'busy';
}

router.post('/stripe', express.raw({ type: 'application/json' }), async (req: any, res) => {
  let event: any;
  try {
    event = StripeService.constructEvent(req.body, req.headers['stripe-signature']);
  } catch (err: any) {
    stripeWebhookErrors.inc({ reason: 'signature_verification', event: 'unknown' });
    console.error(`[StripeWebhook] signature verification failed: ${err.message}`);
    return res.status(400).send('Webhook signature verification failed');
  }

  try {
    const claim = await claimEvent(event.id, event.type);
    if (claim === 'duplicate') return res.json({ received: true, duplicate: true });
    // Another delivery is mid-flight. A non-2xx makes Stripe try again later, so nothing is lost if it dies.
    if (claim === 'busy') return res.status(409).json({ received: false, busy: true });
  } catch (err: any) {
    console.error(`[StripeWebhook] could not claim ${event.id}:`, err?.message);
    return res.status(500).send('Webhook processing error');
  }

  try {
    await dispatch(event);
    await db.run(`UPDATE stripe_events SET processed = ${DONE} WHERE id = ?`, [event.id]);
    res.json({ received: true });
  } catch (err: any) {
    stripeWebhookErrors.inc({ reason: 'processing_error', event: event.type });
    console.error(`[StripeWebhook] ${event.type} ${event.id} failed, Stripe will retry:`, err);
    await db.run(`UPDATE stripe_events SET processed = ${FAILED} WHERE id = ?`, [event.id]).catch(() => {});
    res.status(500).send('Webhook processing error');
  }
});

async function dispatch(event: any): Promise<void> {
  const obj = event.data.object;
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
      return handleCheckoutPaid(obj);
    case 'checkout.session.expired':
      return closeUnpaidCheckout(obj, 'expired');
    case 'checkout.session.async_payment_failed':
      return closeUnpaidCheckout(obj, 'failed');
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
      return handleSubscriptionChanged(obj);
    case 'customer.subscription.deleted':
      return handleSubscriptionDeleted(obj);
    case 'invoice.payment_succeeded':
      return handleInvoicePaid(obj);
    case 'invoice.payment_failed':
      return handleInvoicePaymentFailed(obj);
    case 'payment_intent.payment_failed':
      return handlePaymentIntentFailed(obj);
    case 'account.updated':
      await PayoutService.saveAccountState(obj);
      return;
    case 'charge.refunded':
      return applyRefund(obj);
    case 'charge.dispute.created':
    case 'charge.dispute.closed':
      return applyDispute(obj);
    case 'transfer.created':
      if (isOurs(obj) && obj.metadata.payoutId) await PayoutService.complete(obj.metadata.payoutId, obj.id);
      return;
    case 'transfer.reversed':
      if (isOurs(obj)) await PayoutService.transferReversed(obj);
      return;
    default:
      console.log(`[StripeWebhook] Unhandled event: ${event.type}`);
  }
}

// ── Checkout ──────────────────────────────────────────────────────────────────

const isOurs = (obj: any) => obj?.metadata?.app === STRIPE_APP_TAG;

async function handleCheckoutPaid(session: any) {
  if (!isOurs(session)) return;
  // Bank debits etc. complete checkout BEFORE the money arrives; async_payment_succeeded follows.
  if (session.payment_status === 'unpaid') {
    console.log(`[StripeWebhook] ${session.id} completed but not paid yet; waiting for the funds.`);
    return;
  }

  await rememberPayment(session); // a refund or dispute names the payment, not the checkout

  const m = session.metadata;
  if (m.orderType === 'store_order') return fulfilStoreOrder(session);
  if (m.orderType === 'print_order') return fulfilPrintOrder(session);
  if (m.orderType === 'event_ticket') return fulfilEventTicket(session);
  if (session.mode === 'subscription') return activateSubscription(session);
  if (m.type === 'booking_deposit') return fulfilBookingDeposit(session);
  if (m.type === 'booking') return fulfilBooking(session);
  if (m.trackId) return fulfilTrackPurchase(session);

  // Money arrived and nothing knows what it bought. Fail loudly: it stays visible in Stripe and in our logs.
  throw new Error(`No fulfilment rule for paid checkout ${session.id}`);
}

async function closeUnpaidCheckout(session: any, status: 'expired' | 'failed') {
  if (!isOurs(session)) return;
  await db.run(`UPDATE bst_sales SET status = ? WHERE stripe_session_id = ? AND status = 'pending'`, [status, session.id]);
  await db.run(`UPDATE printorders SET status = ? WHERE paymentintentid = ? AND status = 'pending'`, [status, session.id]);
}

const dollars = (session: any) => (session.amount_total ?? 0) / 100;
const cents = (n: number) => Math.round(n * 100) / 100;

/** ledger_transactions.stripe_session_id is UNIQUE, so one session can only ever be booked once. */
async function alreadyBooked(sessionId: string) {
  return !!(await db.get('SELECT id FROM ledger_transactions WHERE stripe_session_id = ?', [sessionId]));
}

async function fulfilStoreOrder(session: any) {
  const r = await db.run(
    `UPDATE bst_sales SET status = 'completed' WHERE stripe_session_id = ? AND status IN ('pending', 'expired', 'failed')`,
    [session.id]
  );
  if ((r?.changes ?? 0) > 0) {
    for (const s of await db.all<any>('SELECT DISTINCT seller_id FROM bst_sales WHERE stripe_session_id = ? AND seller_id IS NOT NULL', [session.id])) await getWallet(String(s.sellerId));
    return;
  }
  const existing = await db.get('SELECT id FROM bst_sales WHERE stripe_session_id = ?', [session.id]);
  if (!existing) throw new Error(`Paid store order ${session.id} has no recorded sale rows`);
}

/** Single-track purchase (/payments/create-checkout-session and /bandcamp/sell-direct). */
async function fulfilTrackPurchase(session: any) {
  const { trackId, userId } = session.metadata;
  if (!userId) throw new Error(`Track purchase ${session.id} has no buyer`);
  if (await db.get('SELECT id FROM bst_sales WHERE stripe_session_id = ?', [session.id])) return;

  const track = await db.get<any>('SELECT id, user_id, title FROM tracks WHERE id = ?', [Number(trackId)]);
  const gross = dollars(session);
  const rate = Number(session.metadata.commissionRate ?? 0.15);
  const platform = cents(gross * rate);
  // /bandcamp/sell-direct is a Connect charge: Stripe has already paid the creator. Crediting the wallet too would pay twice.
  const settlement = session.metadata.settlement === 'connect' || session.metadata.type === 'digital_sale' ? 'connect' : 'platform';
  await db.run(
    `INSERT INTO bst_sales (product_id, seller_id, buyer_id, track_id, amount, seller_revenue, platform_revenue, stripe_session_id, status, quantity, commission_rate, settlement)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'completed', 1, ?, ?)`,
    [String(trackId), track?.userId ?? null, userId, Number(trackId), gross, cents(gross - platform), platform, session.id, rate, settlement]
  );
  if (track?.userId) await getWallet(String(track.userId));
  eventBus.emit(EVENTS.SALE_COMPLETED, { userId, targetId: trackId, targetType: 'TRACK', amount: gross });
  eventBus.emit(EVENTS.PAYMENT_SUCCEEDED, { session, userId, amount: gross });
}

async function fulfilEventTicket(session: any) {
  const { userId, eventId } = session.metadata;
  const quantity = Number(session.metadata.tickets) || 1;
  await db.transaction(async (tx: any) => {
    const marker = `Ticket checkout ${session.id}`;
    if (await tx.get('SELECT id FROM ledger_transactions WHERE stripe_session_id = ?', [session.id])) return;
    await tx.run(
      `INSERT INTO ledger_transactions (id, tenant_id, user_id, type, amount, status, stripe_session_id, metadata)
       VALUES (?, 'default', ?, ?, ?, 'completed', ?, ?)`,
      [`tx_${session.id}`, userId, LedgerTransactionType.PAYMENT, dollars(session), session.id, JSON.stringify({ eventId, quantity })]
    );
    for (const [suffix, account, amount] of [['a', 'PROCESSOR', -dollars(session)], ['b', 'PLATFORM', dollars(session)]] as const) {
      await tx.run(
        `INSERT INTO ledger_entries (id, tenant_id, transaction_id, account_type, type, amount, description)
         VALUES (?, 'default', ?, ?, ?, ?, ?)`,
        [`ent_${session.id}_${suffix}`, `tx_${session.id}`, account, amount > 0 ? 'credit' : 'debit', amount, marker]
      );
    }
    await tx.run('UPDATE events SET tickets_available = tickets_available - ? WHERE id = ?', [quantity, Number(eventId)]);
    await tx.run(
      'INSERT INTO event_sales (event_id, user_id, tickets, amount) VALUES (?, ?, ?, ?)',
      [Number(eventId), userId, quantity, dollars(session)]
    );
  });
  await notify(userId, 'order_status_update', `Your ${quantity} event ticket${quantity > 1 ? 's are' : ' is'} confirmed.`);
}

async function fulfilPrintOrder(session: any) {
  const { userId, printFileName } = session.metadata;
  if (!userId) throw new Error(`Print order ${session.id} has no buyer`);
  const total = dollars(session);
  // Prints are sold at a 70% markup; checkout charges the item prices with no tax line.
  const cost = cents(total / 1.7);
  const profit = cents(total - cost);

  const order = await db.get<any>('SELECT id FROM printorders WHERE paymentintentid = ?', [session.id]);
  if (order) {
    await db.run(
      `UPDATE printorders SET status = 'processing', amountcharged = ?, zoocostestimate = ?, profitestimate = ? WHERE id = ?`,
      [total, cost, profit, order.id]
    );
  } else {
    await db.run(
      `INSERT INTO printorders (userid, paymentintentid, customeremail, cart, shippingaddress, amountcharged, zoocostestimate, profitestimate, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'processing')`,
      [
        userId, session.id, session.customer_details?.email ?? null,
        JSON.stringify([{ name: printFileName || 'Print order', price: total, quantity: 1 }]),
        session.metadata.shippingAddress ?? JSON.stringify(session.shipping_details ?? {}),
        total, cost, profit,
      ]
    );
  }

  if (await alreadyBooked(session.id)) return;
  await LedgerService.createBalancedTransaction({
    tenantId: 'default',
    type: LedgerTransactionType.PAYMENT,
    description: `Print order: ${printFileName || 'Poster'}`,
    stripeSessionId: session.id,
    metadata: { buyerId: userId, grossAmount: total, printCost: cost, profit },
    // The print cost is ours to pay the printer. It used to be credited to the BUYER's withdrawable wallet.
    entries: [
      { accountType: 'PROCESSOR', amount: -total },
      { accountType: 'PLATFORM', amount: total },
    ],
  });
  await notify(userId, 'order_status_update', 'Payment received. Your print order is being processed.');
  eventBus.emit(EVENTS.PAYMENT_SUCCEEDED, { session, userId, amount: total });
}

async function fulfilBooking(session: any) {
  const { userId, artistId } = session.metadata;
  if (!userId || !artistId) throw new Error(`Booking payment ${session.id} is missing its buyer or artist`);
  if (await alreadyBooked(session.id)) return;

  const total = dollars(session);
  const artist = await db.get<any>('SELECT tenant_id FROM users WHERE id = ?', [artistId]);
  const paidViaConnect = session.metadata.settlement === 'connect';
  const platformFee = paidViaConnect
    ? cents(Number(session.metadata.platformFeeCents) / 100)
    : (await PricingService.calculateSplit(total, artistId)).platformFee;

  await LedgerService.createBalancedTransaction({
    tenantId: artist?.tenantId ?? 'default',
    type: LedgerTransactionType.PAYMENT,
    description: 'Booking payment',
    stripeSessionId: session.id,
    metadata: { buyerId: userId, artistId, grossAmount: total, settlement: paidViaConnect ? 'connect' : 'wallet' },
    // With Connect, Stripe already sent the artist their share. Crediting the wallet too would pay them twice.
    entries: paidViaConnect
      ? [
          { accountType: 'PROCESSOR', amount: -platformFee },
          { accountType: 'PLATFORM', amount: platformFee },
        ]
      : [
          { accountType: 'PROCESSOR', amount: -total },
          { accountType: 'USER', userId: artistId, amount: cents(total - platformFee) },
          { accountType: 'PLATFORM', amount: platformFee },
        ],
  });
  eventBus.emit(EVENTS.PAYMENT_SUCCEEDED, { session, userId, artistId, amount: total });
}

async function fulfilBookingDeposit(session: any) {
  const bookingId = Number(session.metadata.bookingId);
  const booking = await db.get<any>(
    `SELECT b.id, b.user_id, a.user_id AS artist_user_id, u.tenant_id
     FROM bookings b JOIN artists a ON a.id = b.artist_id LEFT JOIN users u ON u.id = a.user_id
     WHERE b.id = ?`,
    [bookingId]
  );
  if (!booking?.artistUserId) throw new Error(`Deposit ${session.id} paid for unknown booking ${bookingId}`);

  const amount = dollars(session);
  if (!(await alreadyBooked(session.id))) {
    await LedgerService.createBalancedTransaction({
      tenantId: booking.tenantId ?? 'default',
      type: LedgerTransactionType.PAYMENT,
      description: `Booking deposit #${bookingId}`,
      stripeSessionId: session.id,
      metadata: { buyerId: booking.userId, bookingId },
      entries: [
        { accountType: 'PROCESSOR', amount: -amount },
        { accountType: 'USER', userId: booking.artistUserId, amount },
      ],
    });
  }
  await db.run(`UPDATE bookings SET status = 'scheduled', payment_status = 'deposit_paid' WHERE id = ?`, [bookingId]);
  await notify(booking.userId, 'booking_confirmed', `Your $${amount.toFixed(2)} deposit was received. Booking #${bookingId} is scheduled.`);
  await notify(booking.artistUserId, 'event_confirmed', `A $${amount.toFixed(2)} deposit was paid for booking #${bookingId}. It is now scheduled.`);
}

// ── Subscriptions ─────────────────────────────────────────────────────────────

async function activateSubscription(session: any) {
  const { userId, tier } = session.metadata;
  if (!userId || !tier) throw new Error(`Subscription checkout ${session.id} is missing its user or tier`);

  // Keyed by our own user id. Later customer.subscription.* events match on the ids stored here.
  const r = await db.run(
    `UPDATE users
       SET stripe_customer_id = COALESCE(?, stripe_customer_id),
           stripe_subscription_id = COALESCE(?, stripe_subscription_id),
           subscription_tier = ?, is_pro = 1, onboarded = 1, subscription_status = 'active'
     WHERE id = ?`,
    [session.customer ?? null, session.subscription ?? null, tier, userId]
  );
  if ((r?.changes ?? 0) === 0) throw new Error(`Subscription ${session.id} paid by unknown user ${userId}`);

  await recordAffiliateCommission(session, userId, tier);
  notifyEcosystem('sonicstream.subscription.started', { tier, amountCents: session.amount_total ?? 0 });
  eventBus.emit(EVENTS.PAYMENT_SUCCEEDED, { session, userId, amount: dollars(session) });
}

async function recordAffiliateCommission(session: any, userId: string, tier: string) {
  const paid = session.amount_total ?? 0;
  if (paid <= 0) return;
  // These tables were created with unquoted camelCase names, which Postgres folds to lowercase.
  // The quoted aliases give one shape on both engines.
  const affiliate = await db.get<any>(
    `SELECT a.id AS "id", a.tenantId AS "tenantId", a.referralCount AS "referralCount"
     FROM referrals r JOIN affiliates a ON a.id = r.affiliateId
     WHERE r.referredUserId = ? AND r.status = 'active'`,
    [userId]
  );
  if (!affiliate) return;

  const count = affiliate.referralCount || 0;
  const rate = count > 500 ? 0.4 : count > 200 ? 0.3 : 0.2;
  const amount = Math.round(paid * rate);
  await db.transaction(async (tx: any) => {
    // The id is derived from the session, so a retried event cannot pay the affiliate twice.
    const r = await tx.run(
      `INSERT INTO affiliate_commissions (id, tenantId, affiliateId, referredUserId, amountCents, subscriptionPaymentId, payoutStatus)
       VALUES (?, ?, ?, ?, ?, ?, 'pending') ON CONFLICT (id) DO NOTHING`,
      [`comm_${session.id}`, affiliate.tenantId || 'default', affiliate.id, userId, amount, session.id]
    );
    if ((r?.changes ?? 0) === 1) {
      await tx.run('UPDATE affiliates SET earningsCents = COALESCE(earningsCents, 0) + ? WHERE id = ?', [amount, affiliate.id]);
    }
  });
  console.log(`[StripeWebhook] ${tier} commission of ${amount} cents recorded for affiliate ${affiliate.id}`);
}

/** Newer Stripe API versions moved the period from the subscription onto its items. */
export function subscriptionPeriodEnd(sub: any): string | null {
  const ts = sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end;
  return ts ? new Date(ts * 1000).toISOString() : null;
}

/** A customer can have an old and a new subscription; only the one on file may change the account. */
const CURRENT_SUB = `stripe_customer_id = ? AND (stripe_subscription_id = ? OR stripe_subscription_id IS NULL)`;

async function handleSubscriptionChanged(sub: any) {
  // 'incomplete' means the first payment has not succeeded: grant nothing, change nothing.
  if (sub.status === 'incomplete') return;

  if (['canceled', 'unpaid', 'incomplete_expired'].includes(sub.status)) {
    await db.run(
      `UPDATE users SET subscription_tier = CASE WHEN COALESCE(founder, 0) = 1 THEN 'pro' ELSE 'free' END, is_pro = COALESCE(founder, 0), subscription_status = ? WHERE ${CURRENT_SUB}`,
      [sub.status, sub.customer, sub.id]
    );
    return;
  }

  // The price decides the tier: it changes on a portal upgrade, while metadata keeps the original.
  const tier = tierFromPriceId(sub.items?.data?.[0]?.price?.id) ?? sub.metadata?.tier ?? null;
  const isPro = ['active', 'trialing', 'past_due'].includes(sub.status) ? 1 : 0;
  await db.run(
    `UPDATE users
     SET subscription_tier = COALESCE(?, subscription_tier), is_pro = ?, subscription_status = ?,
         stripe_subscription_id = ?, subscription_period_end = COALESCE(?, subscription_period_end)
     WHERE ${CURRENT_SUB}`,
    [tier, isPro, sub.status, sub.id, subscriptionPeriodEnd(sub), sub.customer, sub.id]
  );
}

async function handleSubscriptionDeleted(sub: any) {
  const user = await db.get<{ id: string }>(`SELECT id FROM users WHERE ${CURRENT_SUB}`, [sub.customer, sub.id]);
  if (!user) return;
  await db.run(
    `UPDATE users SET subscription_tier = CASE WHEN COALESCE(founder, 0) = 1 THEN 'pro' ELSE 'free' END, is_pro = COALESCE(founder, 0), subscription_status = 'canceled', stripe_subscription_id = NULL
     WHERE id = ?`,
    [user.id]
  );
  await notify(user.id, 'subscription_cancelled', 'Your paid SonicStream subscription has ended. You will not be charged again.');
  eventBus.emit(EVENTS.SUBSCRIPTION_CANCELLED, { customerId: sub.customer });
}

const invoiceSubscription = (invoice: any): string | undefined =>
  invoice.subscription ?? invoice.parent?.subscription_details?.subscription;

async function handleInvoicePaid(invoice: any) {
  const subId = invoiceSubscription(invoice);
  if (!subId) return; // one-time payments are handled by checkout.session.completed
  const ts = invoice.lines?.data?.[0]?.period?.end;
  await db.run(
    `UPDATE users SET subscription_status = 'active', is_pro = 1,
       subscription_period_end = COALESCE(?, subscription_period_end)
     WHERE ${CURRENT_SUB}`,
    [ts ? new Date(ts * 1000).toISOString() : null, invoice.customer, subId]
  );
}

async function handleInvoicePaymentFailed(invoice: any) {
  const subId = invoiceSubscription(invoice);
  if (!subId) return;
  const user = await db.get<{ id: string }>(`SELECT id FROM users WHERE ${CURRENT_SUB}`, [invoice.customer, subId]);
  if (!user) return;
  paymentFailures.inc();
  await db.run(`UPDATE users SET subscription_status = 'past_due' WHERE id = ?`, [user.id]);
  await notify(user.id, 'payment_failed',
    `Your payment failed (attempt ${invoice.attempt_count}). Please update your payment method to keep your subscription active.`
  );
  eventBus.emit(EVENTS.PAYMENT_FAILED, { customerId: invoice.customer, invoiceId: invoice.id });
}

async function handlePaymentIntentFailed(pi: any) {
  if (!isOurs(pi) || !pi.metadata.userId) return;
  const reason = pi.last_payment_error?.message ?? 'Payment declined';
  await notify(pi.metadata.userId, 'payment_failed',
    `Your payment could not be processed: ${reason}. Please try again or update your payment method.`
  );
}

/** Stripe price id → tier. Null when it is not one of ours; never guess a paid tier. */
export function tierFromPriceId(priceId?: string): string | null {
  if (!priceId) return null;
  for (const tier of ['star', 'visionary', 'pro', 'enterprise']) {
    for (const cycle of ['MONTHLY', 'ANNUAL']) {
      if (process.env[`STRIPE_PRICE_${tier.toUpperCase()}_${cycle}`] === priceId) return tier;
    }
  }
  return null;
}

export default router;
