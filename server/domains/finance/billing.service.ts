import { db } from '../../db.js';
import { LedgerService } from './ledger.service.js';
import { FinancialAIService } from './financial-ai.service.js';
import { IdempotencyService } from '../../services/IdempotencyService.js';
import { eventBus, EVENTS } from '../../services/EventBus.js';
import { LedgerTransactionType } from '../../types.js';

export class BillingService {
  /**
   * Creates a checkout session (Simulated)
   */
  static async createCheckoutSession(_userId: string, params: {
    productId: string;
    amount: number;
    description: string;
  }) {
    const sessionId = `cs_${Math.random().toString(36).substr(2, 9)}`;
    console.log(`[BillingService] Creating session for product ${params.productId}`);
    
    return {
      sessionId,
      url: `/checkout/simulated?session_id=${sessionId}`
    };
  }

  /**
   * Handles successful payment webhook
   */
  static async handleSuccessfulPayment(stripeSessionId: string) {
    return await IdempotencyService.runIdempotent(`billing_payment_${stripeSessionId}`, async () => {
      // 1. Fetch session data (Simulated metadata lookup)
      const sessionData = {
        userId: 'user_123', 
        amount: 49.99,
        description: 'SonicStream Pro Subscription',
        tenantId: 'default'
      };

      const user = await db.get('SELECT tenant_id FROM users WHERE id = ?', [sessionData.userId]);
      const tenantId = user?.tenantId || sessionData.tenantId;

      // 2. Record in Balanced Ledger
      // Money moves from PROCESSOR (Stripe) to PLATFORM for subscriptions
      await LedgerService.createBalancedTransaction({
        tenantId,
        type: LedgerTransactionType.PAYMENT,
        description: sessionData.description,
        stripeSessionId: stripeSessionId,
        entries: [
          { accountType: 'PROCESSOR', amount: -sessionData.amount },
          { accountType: 'PLATFORM', amount: sessionData.amount }
        ]
      });

      // Sync AI features after payment
      await FinancialAIService.syncUserFeatures(sessionData.userId);

      // 3. Emit Event
      eventBus.emit(EVENTS.PAYMENT_SUCCEEDED, { stripeSessionId, userId: sessionData.userId, amount: sessionData.amount });

      return { status: 'completed' };
    });
  }
}
