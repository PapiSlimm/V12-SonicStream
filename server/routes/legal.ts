import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { all, run } from '../db.js';
import { notifyAdmins } from '../domains/social/notification.service.js';

const router = Router();

// Ingestion Firewall Middleware (Defensive Perimeter)
export const ingestionFirewall = (req: any, res: any, next: any) => {
  const { title, metadata } = req.body;
  
  // Basic automated blacklist for prohibited metadata at ingestion
  const blacklist = ['test', 'leak', 'unreleased', 'stolen'];
  const content = (title + ' ' + (metadata || '')).toLowerCase();
  
  if (blacklist.some(term => content.includes(term))) {
    return res.status(403).json({ error: 'Ingestion Perimeter: Forbidden metadata terms detected.' });
  }
  
  next();
};

// A claim is recorded for a person to review. It used to remove any track at once, for anyone who typed its title.
router.post('/dmca', rateLimit({ windowMs: 60 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many claims from this connection. Please try again in an hour.' } }), async (req, res) => {
  const claim = z.object({
    trackTitle: z.string().trim().min(1).max(300),
    artistName: z.string().trim().min(1).max(300),
    claimantEmail: z.string().trim().email().max(300),
    reason: z.string().trim().min(10).max(5000),
    declaration: z.literal(true),
  }).safeParse(req.body);
  if (!claim.success) return res.status(400).json({ error: 'Please give the track title, artist, your email, the reason (at least 10 characters) and agree to the declaration.' });
  const { trackTitle, artistName, claimantEmail, reason } = claim.data;

  try {
    const tracks = await all<any>('SELECT id FROM tracks WHERE LOWER(title) = ? AND LOWER(COALESCE(display_artist_name, artist)) = ? LIMIT 20', [trackTitle.toLowerCase(), artistName.toLowerCase()]);
    const notes = JSON.stringify({ trackTitle, artistName, claimantEmail });
    // No exact match still goes to review: the claimant may have misspelled the title.
    for (const trackId of tracks.length ? tracks.map(t => t.id) : [null]) {
      await run('INSERT INTO copyright_takedowns (track_id, reason, admin_notes) VALUES (?, ?, ?)', [trackId, reason, notes]);
    }
    await notifyAdmins('dmca_claim', `Copyright claim to review: "${trackTitle}" by ${artistName}, from ${claimantEmail}.`);
    res.json({ status: 'received', message: `Your claim has been recorded and will be reviewed. We will reply to ${claimantEmail}.` });
  } catch (err) {
    console.error('DMCA claim error:', err);
    res.status(500).json({ error: 'Your claim could not be saved. Please try again.' });
  }
});

export default router;
