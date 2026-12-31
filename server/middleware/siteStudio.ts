import type { Response, NextFunction } from 'express';
import type { AuthRequest } from '../domains/identity/auth.js';
import { get } from '../db.js';
import { canUseSiteStudio } from '../services/SiteStudioPolicy.js';

export async function requireSiteStudio(req: AuthRequest, res: Response, next: NextFunction) {
  if (!req.user?.id) return res.status(401).json({ error: 'Authentication required' });
  try {
    const user = await get<any>('SELECT user_type, subscription_tier, subscription_status, subscription_period_end, stripe_subscription_id, founder FROM users WHERE id = ?', [req.user.id]);
    if (!canUseSiteStudio(user)) return res.status(403).json({ error: 'Site Studio requires an active Visionary, Pro or Enterprise subscription', upgrade_url: '/pricing' });
    next();
  } catch (err) { next(err); }
}
