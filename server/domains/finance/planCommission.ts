/** The marketplace commission each plan is promised on the pricing page (src/constants/pricing.ts), as a share. */
import { SUBSCRIPTION_TIERS } from '../../../src/constants/pricing.js';

export const PRICING_COMMISSION: Record<string, number> = Object.fromEntries(
  Object.values(SUBSCRIPTION_TIERS).map((t) => [t.id, t.limits.marketplaceCommission / 100]),
);
