import Stripe from 'stripe';

/**
 * One live Stripe account serves every V12 app, and Stripe delivers every app's events to every endpoint.
 * All SonicStream checkouts carry this tag so the webhook can tell our money from a sibling app's.
 */
export const STRIPE_APP_TAG = 'sonicstream';

export const STRIPE_WEBHOOK_EVENTS = [
  'checkout.session.completed', 'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed', 'checkout.session.expired',
  'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted',
  'invoice.payment_succeeded', 'invoice.payment_failed', 'payment_intent.payment_failed', 'account.updated',
  'charge.refunded', 'charge.dispute.created', 'charge.dispute.closed', 'transfer.created', 'transfer.reversed',
];

export class StripeService {
  private static stripe: Stripe | null = null;

  private static getStripe(): Stripe {
    if (!this.stripe) {
      if (!process.env.STRIPE_SECRET_KEY) {
        throw new Error('STRIPE_SECRET_KEY is not set. Add it to your environment variables.');
      }
      // No apiVersion pin: the hard-coded '2025-01-27' was rejected by Stripe
      // ("Invalid Stripe API version"), which 400'd EVERY subscription checkout,
      // the billing portal and Connect onboarding. Letting the SDK use the
      // account's current default version (as platform.ts already does) fixes it.
      this.stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
    }
    return this.stripe;
  }

  // ── Used by billing.routes.ts ──────────────────────────────────────────────

  /**
   * Generic one-time payment Checkout Session (used for bookings).
   * Supports optional Connect split via artistStripeAccountId + platformFee.
   */
  static async createCheckoutSession(params: {
    amount: number;                    // in cents
    currency?: string;
    artistStripeAccountId?: string;
    platformFee?: number;              // in cents
    productName?: string;
    metadata?: Record<string, string>;
    successUrl: string;
    cancelUrl: string;
  }): Promise<Stripe.Checkout.Session> {
    const stripe = this.getStripe();

    const sessionParams: Stripe.Checkout.SessionCreateParams = {
      mode: 'payment',
      line_items: [{
        price_data: {
          currency: params.currency ?? 'usd',
          product_data: { name: params.productName ?? params.metadata?.trackTitle ?? 'Music Purchase' },
          unit_amount: params.amount,
        },
        quantity: 1,
      }],
      metadata: { ...params.metadata, app: STRIPE_APP_TAG },
      success_url: params.successUrl,
      cancel_url: params.cancelUrl,
    };

    // Connect split — only set when the artist has a connected Stripe account
    if (params.artistStripeAccountId && params.platformFee !== undefined) {
      sessionParams.payment_intent_data = {
        application_fee_amount: params.platformFee,
        transfer_data: { destination: params.artistStripeAccountId },
      };
    }

    return stripe.checkout.sessions.create(sessionParams);
  }

  /**
   * Retrieve and verify a completed Checkout Session directly from Stripe.
   * Used by the status callbacks so we never trust client-supplied amounts.
   */
  static async retrieveCheckoutSession(
    sessionId: string,
  ): Promise<Stripe.Checkout.Session> {
    return this.getStripe().checkout.sessions.retrieve(sessionId, {
      expand: ['payment_intent', 'line_items'],
    });
  }

  /**
   * Subscription Checkout Session.
   * Attaches to an existing customer when customerId is provided so payment
   * methods carry over between subscriptions.
   */
  static async createSubscriptionCheckoutSession(params: {
    priceId: string;
    customerEmail?: string;
    customerId?: string;
    metadata?: Record<string, string>;
    successUrl: string;
    cancelUrl: string;
  }): Promise<Stripe.Checkout.Session> {
    const stripe = this.getStripe();

    const sessionParams: Stripe.Checkout.SessionCreateParams = {
      mode: 'subscription',
      line_items: [{ price: params.priceId, quantity: 1 }],
      metadata: { ...params.metadata, app: STRIPE_APP_TAG },
      // Copied onto the subscription too, so its later events carry the user and tier.
      subscription_data: { metadata: { ...params.metadata, app: STRIPE_APP_TAG } },
      success_url: params.successUrl,
      cancel_url: params.cancelUrl,
    };

    if (params.customerId) {
      sessionParams.customer = params.customerId;
    } else if (params.customerEmail) {
      sessionParams.customer_email = params.customerEmail;
    }

    return stripe.checkout.sessions.create(sessionParams);
  }

  /**
   * Create a Stripe Customer Portal session so subscribers can self-manage
   * their plan, payment method, and invoices without contacting support.
   */
  static async createPortalSession(
    customerId: string,
    returnUrl: string,
  ): Promise<Stripe.BillingPortal.Session> {
    // SonicStream-branded portal configuration (headline, privacy/terms links, cancel at period end).
    // Without it Stripe uses the account default.
    const configuration = (process.env.STRIPE_PORTAL_CONFIGURATION_ID || '').trim() || undefined;
    return this.getStripe().billingPortal.sessions.create({
      customer: customerId,
      return_url: returnUrl,
      ...(configuration ? { configuration } : {}),
    });
  }

  static async createBillingPortalSession(
    customerId: string,
    returnUrl: string,
  ): Promise<Stripe.BillingPortal.Session> {
    return this.createPortalSession(customerId, returnUrl);
  }

  // ── Original methods (kept intact) ────────────────────────────────────────

  /** One-time payment with explicit Connect split — used by direct sales routes. */
  static async createSplitCheckoutSession(params: {
    amount: number;
    artistStripeId: string;
    platformFeePercent: number;
    metadata: any;
    successUrl: string;
    cancelUrl: string;
  }): Promise<Stripe.Checkout.Session> {
    const stripe = this.getStripe();
    const platformFeeAmount = Math.round(params.amount * (params.platformFeePercent / 100));

    return stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{
        price_data: {
          currency: 'usd',
          product_data: {
            name: 'Digital Track / License',
            description: params.metadata.trackTitle || 'Music Purchase',
          },
          unit_amount: params.amount,
        },
        quantity: 1,
      }],
      payment_intent_data: {
        application_fee_amount: platformFeeAmount,
        transfer_data: { destination: params.artistStripeId },
      },
      metadata: { ...params.metadata, app: STRIPE_APP_TAG },
      success_url: params.successUrl,
      cancel_url: params.cancelUrl,
    });
  }

  /** Verify and construct a Stripe webhook event from raw body + signature. */
  static constructEvent(rawBody: string | Buffer, signature: string): Stripe.Event {
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!webhookSecret) throw new Error('STRIPE_WEBHOOK_SECRET is not set.');
    return this.getStripe().webhooks.constructEvent(rawBody, signature, webhookSecret);
  }

  /**
   * Boot self-check. Logs which Stripe account the key belongs to and whether that account actually has a
   * webhook pointed at us. SonicStream ran for weeks with no endpoint registered and nothing said so.
   */
  static async logStartupCheck(appUrl: string): Promise<void> {
    if (!process.env.STRIPE_SECRET_KEY) return console.warn('[stripe] STRIPE_SECRET_KEY not set: payments are off.');
    try {
      const stripe = this.getStripe();
      const account = await stripe.accounts.retrieve();
      const mode = process.env.STRIPE_SECRET_KEY.includes('_live_') ? 'live' : 'test';
      const { data } = await stripe.webhookEndpoints.list({ limit: 100 });
      const expected = `${appUrl.replace(/\/+$/, '')}/api/webhooks/stripe`;
      const ours = data.find(e => e.url === expected && e.status === 'enabled');
      const missing = ours && !ours.enabled_events.includes('*')
        ? STRIPE_WEBHOOK_EVENTS.filter(e => !(ours.enabled_events as string[]).includes(e)) : [];
      console.log(`[stripe] account=${account.id} mode=${mode} webhook=${ours ? ours.id : 'MISSING'}`);
      if (!ours) console.error(`[stripe] NO WEBHOOK registered for ${expected}: paid checkouts will NOT be fulfilled.`);
      if (missing.length) console.error(`[stripe] webhook is not subscribed to: ${missing.join(', ')}`);
      if (!process.env.STRIPE_WEBHOOK_SECRET) console.error('[stripe] STRIPE_WEBHOOK_SECRET not set: every webhook will be rejected.');
    } catch (err: any) {
      console.error('[stripe] startup check failed:', err?.message);
    }
  }

  /** Move a creator's money to their connected account. A repeat with the same key returns the same transfer. */
  static async createTransfer(params: {
    amount: number; destination: string; description: string;
    transferGroup: string; metadata: Record<string, string>; idempotencyKey: string;
  }): Promise<Stripe.Transfer> {
    return this.getStripe().transfers.create({
      amount: params.amount,
      currency: 'usd',
      destination: params.destination,
      description: params.description,
      transfer_group: params.transferGroup,
      metadata: { ...params.metadata, app: STRIPE_APP_TAG },
    }, { idempotencyKey: params.idempotencyKey });
  }

  static async findTransfer(transferGroup: string): Promise<Stripe.Transfer | null> {
    return (await this.getStripe().transfers.list({ transfer_group: transferGroup, limit: 1 })).data[0] ?? null;
  }

  static async findSessionByPaymentIntent(paymentIntent: string): Promise<Stripe.Checkout.Session | null> {
    return (await this.getStripe().checkout.sessions.list({ payment_intent: paymentIntent, limit: 1 })).data[0] ?? null;
  }

  static async retrieveAccount(accountId: string): Promise<Stripe.Account> {
    return this.getStripe().accounts.retrieve(accountId);
  }

  static async createLoginLink(accountId: string): Promise<Stripe.LoginLink> {
    return this.getStripe().accounts.createLoginLink(accountId);
  }

  /** Create a Stripe Connect Express account for an artist payout profile. */
  static async createConnectAccount(userId: string, email: string): Promise<Stripe.Account> {
    return this.getStripe().accounts.create({
      type: 'express',
      email,
      capabilities: {
        transfers:    { requested: true },
        card_payments: { requested: true },
      },
      metadata: { userId, app: STRIPE_APP_TAG },
    }, { idempotencyKey: `sonicstream_connect_${userId}` });
  }

  /** Generate an onboarding link for a Connect account. */
  static async createOnboardingLink(
    accountId: string,
    returnPath: string,
  ): Promise<Stripe.AccountLink> {
    const appUrl = process.env.APP_URL ?? 'http://localhost:3000';
    return this.getStripe().accountLinks.create({
      account: accountId,
      // Stripe sends the browser here with no auth header, so this must be a page, not our API.
      refresh_url: `${appUrl}/${returnPath}?connect=refresh`,
      return_url:  `${appUrl}/${returnPath}`,
      type: 'account_onboarding',
    });
  }
}
