/* ============================================================================
 *  BILLING PORTAL — one call opens the member's own Stripe billing portal.
 *  POST /api/billing/portal returns a single-use portal URL scoped to the
 *  signed-in member (customer resolved server-side). There they update their
 *  card, download invoices, change billing email and cancel at period end.
 *  409 = no subscription yet → the caller sends them to pricing.
 * ========================================================================== */
import { apiFetch } from '../api/apiFetch';

export type PortalResult = 'opened' | 'no_subscription' | 'unconfigured' | 'error';

export async function openBillingPortal(): Promise<PortalResult> {
  try {
    const data = await apiFetch<{ url?: string }>('/api/billing/portal', { method: 'POST' });
    if (!data?.url) return 'error';
    window.location.assign(data.url);
    return 'opened';
  } catch (e: any) {
    if (e?.status === 409) return 'no_subscription';
    if (e?.status === 503) return 'unconfigured';
    return 'error';
  }
}
