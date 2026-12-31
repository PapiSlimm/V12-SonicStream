import { Router } from 'express';
import { authenticateToken } from '../identity/auth.js';
import { LedgerService } from './ledger.service.js';
import { getEntries, getWallet } from './creator-wallet.service.js';
import { RoyaltyService } from './royalty.service.js';
import { FinancialAIService } from './financial-ai.service.js';
import { AppError } from '../../middleware/error.js';
import { randomUUID } from 'crypto';
import { db, transaction } from '../../db.js';
import { z } from 'zod';

const router = Router();

// Get balance for user
router.get('/balance', authenticateToken, async (req: any, res) => {
  const w = await getWallet(String(req.user.id));
  res.json({ balance: w.availableCents / 100, pending: w.pendingCents / 100, held: w.heldCents / 100 });
});

// Get AI financial features for user
router.get('/ai-features', authenticateToken, async (req: any, res) => {
  // Sync before fetching to ensure matrix is calibrated
  const features = await FinancialAIService.syncUserFeatures(req.user.id);
  res.json(features);
});

// Get ledger history
router.get('/entries', authenticateToken, async (req: any, res) => {
  const now = Date.now();
  const rows = await getEntries(String(req.user.id));
  res.json(rows.map((e: any) => ({
    id: e.id, type: e.kind, description: e.description, entryAmount: Number(e.amountCents) / 100,
    createdAt: new Date(Number(e.createdAtMs)).toISOString(), status: Number(e.availableAtMs) > now ? 'clearing' : 'cleared',
  })));
});

// Admin/Platform Dashboard Stats
router.get('/dashboard', authenticateToken, async (req: any, res) => {
  if (req.user.userType !== 'admin' && req.user.userType !== 'business') {
    throw new AppError('Unauthorized access to dashboard matrix', 403);
  }
  const stats = await LedgerService.getRevenueDashboard(req.user.tenantId);
  res.json(stats);
});

/** Only the track's owner (or an admin) may see or change who is paid for it. */
async function ownTrack(req: any, trackId: string) {
  const track = await db.get<any>('SELECT id, user_id, owner_user_id FROM tracks WHERE id = ?', [Number(trackId) || 0]);
  if (!track) throw new AppError('Track not found', 404);
  if (![track.userId, track.ownerUserId].includes(req.user.id) && req.user.userType !== 'admin') throw new AppError('Only the owner of this track can do that', 403);
}

const share = z.number().min(0).max(100);
const splitsBody = z.object({
  trackId: z.coerce.string(),
  splits: z.array(z.object({
    // A SonicStream artist id, or the email address that artist signs in with.
    artistId: z.coerce.string().trim().min(1),
    ownershipShare: z.number().gt(0).max(100),
    publishingShare: share.default(100),
    mechanicalShare: share.default(100),
    neighboringShare: share.default(100),
  })).min(1).max(50),
});

// Configure split ownership and publishing percentages
router.post('/splits', authenticateToken, async (req: any, res) => {
  const parsed = splitsBody.safeParse(req.body);
  if (!parsed.success) throw new AppError('Every person needs an email address and a share above 0%.', 400);
  const { trackId, splits } = parsed.data;
  await ownTrack(req, trackId);
  if (Math.abs(splits.reduce((sum, s) => sum + s.ownershipShare, 0) - 100) > 0.001) throw new AppError('Ownership shares must add up to exactly 100%.', 400);

  // An unknown person would silently lose their share when royalties are paid, so refuse them here.
  const people: string[] = [];
  for (const { artistId } of splits) {
    const artist = artistId.includes('@')
      ? await db.get<any>('SELECT a.id FROM artists a JOIN users u ON u.id = a.user_id WHERE LOWER(u.email) = ? ORDER BY a.id LIMIT 1', [artistId.toLowerCase()])
      : await db.get<any>('SELECT id FROM artists WHERE CAST(id AS TEXT) = ?', [artistId]);
    if (!artist) throw new AppError(`No SonicStream artist was found for "${artistId}". They need an artist account first.`, 400);
    people.push(String(artist.id));
  }
  if (new Set(people).size !== people.length) throw new AppError('Each person can only be listed once.', 400);

  await transaction(async (tx) => {
    await tx.run('DELETE FROM rights_splits WHERE track_id = ?', [trackId]);
    for (const [i, s] of splits.entries()) {
      await tx.run(
        `INSERT INTO rights_splits (
          id, track_id, artist_id, ownership_share, publishing_share, mechanical_share, neighboring_share
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [`spl_${randomUUID()}`, trackId, people[i], s.ownershipShare, s.publishingShare, s.mechanicalShare, s.neighboringShare]
      );
    }
  });

  res.json({ success: true, message: 'Royalty splits saved.' });
});

// Retrieve split shares for a track
router.get('/splits/:trackId', authenticateToken, async (req: any, res) => {
  await ownTrack(req, req.params.trackId);
  res.json(await db.all(
    'SELECT rs.*, a.name AS artist_name FROM rights_splits rs LEFT JOIN artists a ON CAST(a.id AS TEXT) = rs.artist_id WHERE rs.track_id = ? ORDER BY rs.ownership_share DESC',
    [req.params.trackId]
  ));
});

export default router;
