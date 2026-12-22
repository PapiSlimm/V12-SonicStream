/** Server-authoritative Studio access. A platform flag never grants paid access. */
export function canUseSiteStudio(user: { userType?: string; subscriptionTier?: string; subscriptionStatus?: string; subscriptionPeriodEnd?: string | Date | null; stripeSubscriptionId?: string | null } | undefined, now = Date.now()): boolean {
  if (!user) return false;
  if (user.userType === 'admin') return true;
  if (!['visionary', 'pro', 'enterprise'].includes(String(user.subscriptionTier).toLowerCase())) return false;
  if (!['active', 'trialing'].includes(String(user.subscriptionStatus).toLowerCase())) return false;
  if (!user.stripeSubscriptionId || !user.subscriptionPeriodEnd) return false;
  {
    const end = new Date(user.subscriptionPeriodEnd).getTime();
    if (!Number.isFinite(end) || end <= now) return false;
  }
  return true;
}
