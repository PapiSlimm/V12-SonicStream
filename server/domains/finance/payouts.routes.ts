import { Router } from 'express';
import { authenticateToken, AuthRequest } from '../identity/auth.js';
import { randomUUID } from 'crypto';
import { all, get, transaction } from '../../db.js';
import { AppError } from '../../middleware/error.js';
import { z } from 'zod';

const router = Router();

const payoutSchema = z.object({
  amount: z.number().positive(),
  method: z.string().min(1),
});

router.get('/', authenticateToken, async (req: AuthRequest, res) => {
  const payouts = await all('SELECT * FROM payouts WHERE user_id = ? ORDER BY created_at DESC', [req.user?.id]);
  res.json(payouts);
});

// 2026-09-21: the PayoutDashboard component calls /history — same data, second path.
router.get('/history', authenticateToken, async (req: AuthRequest, res) => {
  const payouts = await all('SELECT * FROM payouts WHERE user_id = ? ORDER BY created_at DESC', [req.user?.id]);
  res.json(payouts);
});

router.post('/request', authenticateToken, async (req: AuthRequest, res) => {
  const validated = payoutSchema.parse(req.body);
  const { amount } = validated;

  const user = await get<{ balance: number; payoutThreshold: number }>('SELECT balance, payout_threshold FROM users WHERE id = ?', [req.user?.id]);
  if (!user) throw new AppError('User not found', 404);
  
  if (user.balance < amount) {
    throw new AppError('Insufficient balance', 400);
  }

  if (amount < (user.payoutThreshold || 10)) {
    throw new AppError(`Minimum payout amount is $${user.payoutThreshold || 10}`, 400);
  }

  const id = `pay_${randomUUID()}`;
  await transaction(async (tx: any) => {
    // The balance test is inside the UPDATE, so two requests at once cannot both spend the same money.
    const held = await tx.run('UPDATE users SET balance = balance - ? WHERE id = ? AND balance >= ?', [amount, req.user!.id, amount]);
    if (!held.changes) throw new AppError('Insufficient balance', 400);
    await tx.run("INSERT INTO payouts (id, user_id, amount, status) VALUES (?, ?, ?, 'pending')", [id, req.user!.id, amount]);
  });

  res.json({ id, status: 'pending', amount });
});

export default router;
