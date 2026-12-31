import { Router } from 'express';
import { z } from 'zod';
import { authenticateToken, AuthRequest } from '../identity/auth.js';
import { PayoutService, toCents } from './payout.service.js';

const router = Router();
router.use(authenticateToken);
const uid = (req: AuthRequest) => String(req.user!.id);

const list = async (req: AuthRequest, res: any) => res.json(await PayoutService.list(uid(req)));
router.get('/', list);
router.get('/history', list);

/** Everything the Revenue page needs: balances in cents, whether payouts are on, and the Connect state. */
router.get('/summary', async (req: AuthRequest, res) => { res.json(await PayoutService.summary(uid(req))); });

router.post('/request', async (req: AuthRequest, res) => {
  const { amount } = z.object({ amount: z.number().positive() }).parse(req.body);
  const p = await PayoutService.request(uid(req), toCents(amount), { requestKey: req.get('idempotency-key') || undefined });
  res.json({ id: p.id, status: p.status, amount: p.amountCents / 100, amountCents: p.amountCents });
});

router.post('/connect', async (req: AuthRequest, res) => { res.json({ url: await PayoutService.startOnboarding(uid(req)) }); });
router.post('/connect/dashboard', async (req: AuthRequest, res) => { res.json({ url: await PayoutService.dashboardLink(uid(req)) }); });

export default router;
