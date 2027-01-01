/**
 * Platform routes (2026-09-21) — closes the "dead namespaces" audit findings:
 * nine API namespaces the client UI calls that had no server mount, so every
 * button behind them 404'd (stats, support, email-logs, site-builder,
 * distribution, venues, digital download, sales checkout, stream fallback).
 *
 * Mounted LAST at '/api' in server.ts, so it never shadows an existing router.
 * Every endpoint is DB-backed; nothing fakes success it did not perform.
 */
import { isReleased } from '../domains/music/tracks.routes.js';
import { Router } from 'express';
import { STRIPE_APP_TAG } from '../domains/finance/stripe.service.js';
import Stripe from 'stripe';
import { authenticateToken, authenticateAdmin, AuthRequest } from '../domains/identity/auth.js';
import { all, get, run } from '../db.js';
import { AppError } from '../middleware/error.js';
import { config } from '../config.js';
import { getSignedUrl, getWritablePath, getGCSBucket, uploadToGCS } from '../utils/storage.js';
import { acceptUpload } from '../middleware/upload.js';
import { notifyAdmins } from '../domains/social/notification.service.js';
import { JWTService } from '../domains/identity/jwt.service.js';
import { founderSeats } from '../domains/identity/founders.js';
import { PRICING_COMMISSION } from '../domains/finance/planCommission.js';
import { randomUUID } from 'crypto';
import path from 'path';
import fs from 'fs';

const router = Router();
const uid = (req: AuthRequest) => req.user?.id;

const productUpload = acceptUpload('file', 'products', ['image']);
const productFileUpload = acceptUpload('file', 'product-files', ['audio', 'video', 'image', 'archive']);

const isDigital = (p: any) => /^digital/i.test(String(p?.kind || ''));
const hasTracks = (p: any) => { try { return JSON.parse(p?.trackIds || '[]').length > 0; } catch { return false; } };
/** A digital product with nothing attached would take a buyer's money and deliver nothing. */
const missingFile = (p: any) => isDigital(p) && !p.fileUrl && !hasTracks(p);

/** Who is looking, when they are signed in; nobody is turned away. */
const viewerId = (req: any): string | undefined => {
  try { return JWTService.verifyToken(String(req.headers.authorization || '').split(' ')[1])?.uid; } catch { return undefined; }
};

/** Real seller names and real reviews. */
async function shapeProducts(rows: any[]): Promise<any[]> {
  if (!rows.length) return [];
  const reviews = await all<any>('SELECT product_id, COUNT(*) AS n, AVG(rating) AS average FROM product_reviews GROUP BY product_id').catch(() => []);
  const byProduct = new Map(reviews.map((r: any) => [r.productId, r]));
  return rows.map((row) => {
    const { fileUrl, fileName, ...rest } = shapeProductRow(row); // the file itself is for buyers only
    const r = byProduct.get(row.id);
    return { ...rest, needsFile: missingFile(row), reviewCount: Number(r?.n) || 0, averageRating: Math.round((Number(r?.average) || 0) * 10) / 10 };
  });
}
const PRODUCT = 'SELECT p.*, u.name AS seller_name FROM bst_products p LEFT JOIN users u ON u.id = p.user_id';

/**
 * Normalize a raw bst_products row into the client Product shape. The table
 * stores snake_case columns and uses `kind` (not `type`); a creator product's
 * image URL lives in the overloaded `source` column (BST-generated rows use
 * `source` as a dedup key, so only treat it as an image when it looks like a
 * URL). Without this the client read product.type === undefined and crashed on
 * .replace() — the /marketplace white-screen. Defensive: never throws.
 */
const shapeProductRow = (row: any): any => {
  if (!row || typeof row !== 'object') return row;
  const priceNum = Number(row.price);
  const src = row.source;
  const looksUrl = typeof src === 'string' && (src.startsWith('http') || src.startsWith('/'));
  return {
    ...row,
    id: row.id,
    sellerId: row.userId ?? row.sellerId ?? '',
    sellerName: row.sellerName,
    type: row.kind || 'product',
    price: Number.isFinite(priceNum) ? priceNum : 0,
    imageUrl: looksUrl ? src : (row.imageUrl || undefined),
    name: row.name || 'Untitled',
    description: row.description || '',
    status: row.status || 'published',
    isOfficial: row.createdBy === 'bst' || row.createdBy === 'system',
    createdAt: row.publishedAt || row.createdAt,
  };
};

/* ── /api/stats — public platform counters ─────────────────────────────── */
router.get('/stats', async (_req, res) => {
  const [users, tracks, plays, artists] = await Promise.all([
    get<{ c: number }>('SELECT COUNT(*) as c FROM users'),
    get<{ c: number }>("SELECT COUNT(*) as c FROM tracks WHERE status != 'deleted'"),
    get<{ c: number }>('SELECT COALESCE(SUM(plays),0) as c FROM tracks'),
    get<{ c: number }>('SELECT COUNT(DISTINCT artist_id) as c FROM tracks'),
  ]);
  res.json({
    users: users?.c || 0,
    tracks: tracks?.c || 0,
    totalPlays: plays?.c || 0,
    artists: artists?.c || 0,
  });
});

/* ── /api/support/tickets ──────────────────────────────────────────────── */
router.get('/support/tickets', authenticateToken, async (req: AuthRequest, res) => {
  const rows = await all('SELECT * FROM support_tickets WHERE user_id = ? ORDER BY created_at DESC', [uid(req)]);
  res.json(rows || []);
});
router.post('/support/tickets', authenticateToken, async (req: AuthRequest, res) => {
  const { subject, message, category, priority } = req.body || {};
  if (!subject || !message) throw new AppError('subject and message are required', 400);
  await run(
    'INSERT INTO support_tickets (user_id, subject, message, category, priority, status) VALUES (?, ?, ?, ?, ?, ?)',
    [uid(req), String(subject).slice(0, 200), String(message).slice(0, 5000), category || 'general', priority || 'normal', 'open']
  );
  // A question nobody is told about is a question nobody answers.
  await notifyAdmins('support_ticket', `Support: ${String(subject).slice(0, 120)}`).catch((e: any) => console.error('[support] admins were not told:', e?.message));
  res.json({ success: true });
});

/* ── /api/email-logs ───────────────────────────────────────────────────── */
router.get('/email-logs', authenticateToken, async (req: AuthRequest, res) => {
  const rows = await all(
    'SELECT * FROM email_notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 100', [uid(req)]
  ).catch(() => []);
  res.json(rows || []);
});

/* /api/site-builder moved to server/routes/sitebuilder.ts (2026-09-22 —
   full studio: pages, revisions, CMS collections, compiler, publish). */

/* ── /api/founders — free seats left, for the public countdown ─────────── */
router.get('/founders', async (_req, res) => { res.json(await founderSeats()); });

/* ── /api/distribution ─────────────────────────────────────────────────── */
router.get('/distribution/releases', authenticateToken, async (req: AuthRequest, res) => {
  const rows = await all('SELECT * FROM releases WHERE user_id = ? ORDER BY created_at DESC', [uid(req)]);
  res.json(rows || []);
});
router.post('/distribution/releases', authenticateToken, async (req: AuthRequest, res) => {
  const { title, type, genre, releaseDate } = req.body || {};
  if (!String(title || '').trim()) throw new AppError('Give the release a title first.', 400);
  const id = `rel_${randomUUID()}`;
  await run('INSERT INTO releases (id, user_id, artist_id, title, type, status, genre, release_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [id, uid(req), uid(req), String(title).trim().slice(0, 200), String(type || 'SINGLE').slice(0, 20), 'PACKAGED', genre || null, releaseDate || null]);
  res.status(201).json(await get('SELECT * FROM releases WHERE id = ?', [id]));
});
router.post('/distribution/releases/:id/distribute', authenticateToken, async (req: AuthRequest, res) => {
  const rel = await get<any>('SELECT * FROM releases WHERE id = ? AND user_id = ?', [req.params.id, uid(req)]);
  if (!rel) throw new AppError('Release not found', 404);
  await run("UPDATE releases SET status = 'SUBMITTED' WHERE id = ?", [req.params.id]);
  res.json({ success: true, message: 'Release published' });
});
router.post('/distribution/distribute', authenticateToken, async (req: AuthRequest, res) => {
  const { trackId, platforms } = req.body || {};
  if (!trackId) throw new AppError('trackId is required', 400);
  const track = await get<any>('SELECT * FROM tracks WHERE id = ? AND (user_id = ? OR owner_user_id = ?)',
    [trackId, uid(req), uid(req)]);
  if (!track) throw new AppError('Track not found', 404);
  const relId = `rel_${trackId}_${Date.now()}`;
  await run(
    "INSERT INTO releases (id, user_id, artist_id, title, type, status, genre) VALUES (?, ?, ?, ?, 'SINGLE', 'SUBMITTED', ?)",
    [relId, uid(req), track.artistId || uid(req), track.title, track.genre || null]
  );
  // 2026-10-08 REPOSITION: no DSP delivery claims — a release goes live on the
  // creator's own storefront and catalog, and we say exactly that.
  res.json({ success: true, message: `"${track.title}" is published to your storefront and catalog`, releaseId: relId });
});
router.get('/distribution/smart-links', authenticateToken, async (req: AuthRequest, res) => {
  const rows = await all('SELECT * FROM smart_links WHERE user_id = ? ORDER BY created_at DESC', [uid(req)]);
  res.json(rows || []);
});
router.post('/distribution/smart-links', authenticateToken, async (req: AuthRequest, res) => {
  const { title, targetUrl, slug, links } = req.body || {};
  if (!title) throw new AppError('title is required', 400);
  const id = `sl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  await run('INSERT INTO smart_links (id, user_id, title, slug, target_url, links) VALUES (?, ?, ?, ?, ?, ?)',
    [id, uid(req), String(title).slice(0, 200), slug || id, targetUrl || null, JSON.stringify(links || [])]);
  res.json({ id, success: true });
});
router.delete('/distribution/smart-links/:id', authenticateToken, async (req: AuthRequest, res) => {
  await run('DELETE FROM smart_links WHERE id = ? AND user_id = ?', [req.params.id, uid(req)]);
  res.json({ success: true });
});

/* ── /api/venues (my-venues BEFORE :id — route order matters) ──────────── */
router.get('/venues/my-venues', authenticateToken, async (req: AuthRequest, res) => {
  const rows = await all('SELECT * FROM venues WHERE owner_id = ? ORDER BY created_at DESC', [uid(req)]);
  res.json(rows || []);
});
router.get('/venues', async (_req, res) => {
  const rows = await all("SELECT * FROM venues WHERE status = 'active' ORDER BY created_at DESC LIMIT 200");
  res.json(rows || []);
});
router.get('/venues/:id', async (req, res) => {
  const v = await get('SELECT * FROM venues WHERE id = ?', [req.params.id]);
  if (!v) throw new AppError('Venue not found', 404);
  res.json(v);
});
router.post('/venues', authenticateToken, async (req: AuthRequest, res) => {
  const { name, address, city, capacity, description } = req.body || {};
  if (!name) throw new AppError('name is required', 400);
  const r = await run(
    "INSERT INTO venues (owner_id, name, address, city, capacity, description, status) VALUES (?, ?, ?, ?, ?, ?, 'active')",
    [uid(req), String(name).slice(0, 200), address || null, city || null, capacity || null, description || null]
  );
  const v = await get('SELECT * FROM venues WHERE id = ?', [r.lastID]);
  res.json(v);
});
router.patch('/venues/:id', authenticateToken, async (req: AuthRequest, res) => {
  const v = await get<any>('SELECT * FROM venues WHERE id = ? AND owner_id = ?', [req.params.id, uid(req)]);
  if (!v) throw new AppError('Venue not found', 404);
  const { name, address, city, capacity, description, status } = req.body || {};
  await run('UPDATE venues SET name=?, address=?, city=?, capacity=?, description=?, status=? WHERE id=?',
    [name ?? v.name, address ?? v.address, city ?? v.city, capacity ?? v.capacity, description ?? v.description, status ?? v.status, req.params.id]);
  res.json(await get('SELECT * FROM venues WHERE id = ?', [req.params.id]));
});

/* ── /api/digital/download — verified download link ────────────────────── */
router.get('/digital/download/:sessionId/:trackId', authenticateToken, async (req: AuthRequest, res) => {
  const track = await get<any>('SELECT * FROM tracks WHERE id = ?', [req.params.trackId]);
  if (!track) throw new AppError('Track not found', 404);
  const owns = track.userId === uid(req) || track.ownerUserId === uid(req);
  const sale = await get(
    // 'completed' only: rows are created as 'pending' the moment a checkout OPENS, before anyone pays.
    "SELECT id FROM bst_sales WHERE buyer_id = ? AND track_id = ? AND status = 'completed'", [uid(req), req.params.trackId]);
  if (!owns && !sale) throw new AppError('Purchase not found for this track', 402);
  const url = track.fileUrl || track.streamUrl;
  if (!url) throw new AppError('Audio file not available', 404);
  res.json({ download_url: url, filename: `${(track.title || 'track').replace(/[^a-zA-Z0-9 _-]/g, '')}.mp3` });
});

/* ── /api/sales/checkout — real Stripe when configured, honest 503 when not */
router.post('/sales/checkout', authenticateToken, async (req: AuthRequest, res) => {
  const { items } = req.body || {};
  if (!Array.isArray(items) || items.length === 0) throw new AppError('items[] required', 400);
  if (!config.STRIPE_SECRET_KEY || String(config.STRIPE_SECRET_KEY).includes('placeholder')) {
    return res.status(503).json({ error: 'payments_not_configured', message: 'Checkout is not enabled yet — payment processing is being set up.' });
  }
  const stripe = new Stripe(config.STRIPE_SECRET_KEY);

  // ── Commission model (2026-10-08) ──────────────────────────────────────
  // Funds settle in the PLATFORM Stripe account; the per-item split is
  // computed here (server-side prices only — client amounts are never
  // trusted) and recorded as pending bst_sales rows. The webhook marks them
  // completed on payment. Vendor payouts are ledger-driven; swapping the
  // payout step for Stripe Connect transfers later won't touch this math.
  // Tiered by product type (2026-10-08): physical 5%, digital 15%, service
  // 10% — each env-overridable; anything unrecognized falls back to the flat
  // COMMISSION_RATE. Rates are clamped to [0, 50%].
  const clamp = (v: any, dflt: number) => Math.min(0.5, Math.max(0, Number(v ?? dflt)));
  const COMMISSION_RATE = clamp(process.env.COMMISSION_RATE, 0.10);
  const TIER_RATES: Record<string, number> = {
    physical: clamp(process.env.COMMISSION_PHYSICAL, 0.05),
    digital: clamp(process.env.COMMISSION_DIGITAL, 0.15),
    service: clamp(process.env.COMMISSION_SERVICE, 0.10),
  };
  // Listings say 'digital_download' and 'physical_good'; both used to miss their own rate.
  const rateFor = async (kind: string | null | undefined, sellerId: string | null) => {
    const byType = TIER_RATES[String(kind || '').toLowerCase().split('_')[0]] ?? COMMISSION_RATE;
    const seller = sellerId ? await get<any>('SELECT subscription_tier FROM users WHERE id = ?', [sellerId]) : null;
    // The pricing page promises each plan its own commission, so nobody is charged more than that.
    return Math.min(byType, PRICING_COMMISSION[String(seller?.subscriptionTier || 'free')] ?? byType);
  };

  const line_items: Stripe.Checkout.SessionCreateParams.LineItem[] = [];
  const resolved: { productId: string; sellerId: string | null; trackId: number | null; qty: number; unitCents: number; rate: number }[] = [];
  for (const it of items.slice(0, 20)) {
    const bst = await get<any>('SELECT * FROM bst_products WHERE id = ?', [it.productId]);
    if (bst && (bst.status !== 'published' || missingFile(bst))) throw new AppError(`"${bst.name}" is not ready to be sold yet.`, 409);
    const trk = bst ? null : await get<any>('SELECT id, artist_id, user_id, owner_user_id, title as name, price FROM tracks WHERE id = ?', [it.productId]);
    const p = bst || trk;
    if (!p) continue;
    const qty = Math.max(1, Number(it.quantity) || 1);
    const unitCents = Math.round(Number(p.price || 0) * 100);
    if (!(unitCents >= 50)) throw new AppError(`"${p.name}" does not have a price it can be sold at.`, 409);
    const sellerId = (bst ? (bst.userId || bst.createdBy || null) : (trk?.userId || trk?.ownerUserId || trk?.artistId || null)) as string | null; // the uploader is who gets paid
    resolved.push({
      productId: String(it.productId),
      sellerId,
      trackId: trk ? Number(trk.id) : null,
      qty,
      unitCents,
      rate: await rateFor(bst ? bst.kind : 'digital', sellerId), // a track is a digital good
    });
    line_items.push({
      quantity: qty,
      price_data: {
        currency: 'usd',
        unit_amount: unitCents,
        product_data: { name: String(p.name || p.title || 'SonicStream item').slice(0, 120) },
      },
    });
  }
  if (!line_items.length) throw new AppError('No valid items', 400);
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    line_items,
    success_url: `${config.APP_URL}/store/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${config.APP_URL}/marketplace`,
    metadata: { userId: String(uid(req) || ''), orderType: 'store_order', app: STRIPE_APP_TAG },
  });

  // Pending commission rows, one per line item — finalized by the webhook.
  for (const r of resolved) {
    const grossUsd = (r.unitCents * r.qty) / 100;
    const platformUsd = Math.round(grossUsd * r.rate * 100) / 100;
    const sellerUsd = Math.round((grossUsd - platformUsd) * 100) / 100;
    await run(
      `INSERT INTO bst_sales (product_id, seller_id, buyer_id, track_id, amount, seller_revenue, platform_revenue, stripe_session_id, status, quantity, commission_rate)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      [r.productId, r.sellerId, uid(req), r.trackId, grossUsd, sellerUsd, platformUsd, session.id, r.qty, r.rate]
    );
  }

  res.json({ url: session.url });
});

/* ── /api/commission-rates — public, feeds the vendor earnings calculator ─ */
router.get('/commission-rates', (_req, res) => {
  const clamp = (v: any, dflt: number) => Math.min(0.5, Math.max(0, Number(v ?? dflt)));
  res.json({
    default: clamp(process.env.COMMISSION_RATE, 0.10),
    physical: clamp(process.env.COMMISSION_PHYSICAL, 0.05),
    digital: clamp(process.env.COMMISSION_DIGITAL, 0.15),
    service: clamp(process.env.COMMISSION_SERVICE, 0.10),
  });
});

/* ── /api/products/:id/download — expiring links for digital purchases ────
   Buyer must hold a COMPLETED sale for the product (sellers get their own
   files too). R2-hosted files come back as 1-hour signed URLs, so links
   can't be shared publicly; local-disk files return their direct path. */
router.get('/products/:id/download', authenticateToken, async (req: AuthRequest, res) => {
  const product = await get<any>('SELECT * FROM bst_products WHERE id = ?', [req.params.id]);
  if (!product) throw new AppError('Product not found', 404);

  const isSeller = product.userId === uid(req);
  if (!isSeller) {
    const sale = await get<any>(
      "SELECT id FROM bst_sales WHERE product_id = ? AND buyer_id = ? AND status = 'completed'",
      [req.params.id, uid(req)]
    );
    if (!sale) throw new AppError('Purchase required', 403);
  }

  const trackIds: any[] = (() => { try { return JSON.parse(product.trackIds || '[]'); } catch { return []; } })();
  const pubBase = (process.env.R2_PUBLIC_URL || '').replace(/\/+$/, '');
  const links: { trackId: any; title: string; url: string; expiresInSeconds: number | null }[] = [];

  for (const tid of trackIds.slice(0, 50)) {
    const trk = await get<any>('SELECT id, title, file_url, stream_url FROM tracks WHERE id = ?', [tid]);
    if (!trk) continue;
    const fileUrl: string = trk.fileUrl || trk.streamUrl || '';
    if (!fileUrl) continue;
    if (pubBase && fileUrl.startsWith(pubBase + '/')) {
      const key = fileUrl.slice(pubBase.length + 1);
      try {
        const signed = await getSignedUrl(key, 3600, `${trk.title || 'track'}${path.extname(key)}`);
        links.push({ trackId: trk.id, title: trk.title, url: signed, expiresInSeconds: 3600 });
        continue;
      } catch (e: any) {
        console.error('[download] signing failed, falling back to public URL:', e?.message);
      }
    }
    links.push({ trackId: trk.id, title: trk.title, url: fileUrl, expiresInSeconds: null });
  }

  if (product.fileUrl) {
    const key = pubBase && product.fileUrl.startsWith(pubBase + '/') ? product.fileUrl.slice(pubBase.length + 1) : '';
    links.push({ trackId: null, title: product.fileName || product.name, url: key ? await getSignedUrl(key, 3600, product.fileName || product.name) : product.fileUrl, expiresInSeconds: key ? 3600 : null });
  }

  if (!links.length) throw new AppError('This product has no downloadable files attached', 404);
  res.json({ productId: product.id, name: product.name, links });
});

/* ── /api/stream — HLS fallback playlist (whole file as one segment) ───── */
router.get('/stream/:trackId/index.m3u8', async (req, res) => {
  const track = await get<any>('SELECT hls_url, file_url, stream_url, duration, status FROM tracks WHERE id = ?', [req.params.trackId]);
  if (!isReleased(track)) return res.status(404).send('Not found');
  if (track.hlsUrl) return res.redirect(302, track.hlsUrl);
  const src = track.fileUrl || track.streamUrl;
  if (!src) return res.status(404).send('No audio');
  const dur = Math.max(1, Math.round(Number(track.duration) || 300));
  res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
  res.send(`#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:${dur}\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:${dur}.0,\n${src}\n#EXT-X-ENDLIST\n`);
});
router.get('/stream/:trackId/index.mpd', async (req, res) => {
  const track = await get<any>('SELECT dash_url, status FROM tracks WHERE id = ?', [req.params.trackId]);
  if (isReleased(track) && track?.dashUrl) return res.redirect(302, track.dashUrl);
  res.status(404).json({ error: 'dash_not_available', message: 'DASH stream not generated for this track; the player falls back to HLS/direct audio.' });
});

/* ── /api/verification — moved off Firestore (2026-10-08) ──────────────── */
router.post('/verification', authenticateToken, async (req: AuthRequest, res) => {
  const { category, links, message } = req.body || {};
  const user = await get<any>('SELECT name, email FROM users WHERE id = ?', [uid(req)]);
  const r = await run(
    `INSERT INTO verification_requests (user_id, user_name, user_email, category, links, message, status)
     VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
    [uid(req), user?.name || 'Anonymous', user?.email || '', category || null,
     JSON.stringify(links || []), message || null]
  );
  await run("UPDATE users SET verification_status = 'pending' WHERE id = ?", [uid(req)]).catch(() => {});
  res.json({ id: r.lastID, success: true });
});
router.get('/verification/requests', authenticateAdmin, async (_req, res) => {
  const rows = await all('SELECT * FROM verification_requests ORDER BY created_at DESC').catch(() => []);
  res.json(rows || []);
});
router.post('/verification/requests/:id/status', authenticateAdmin, async (req: AuthRequest, res) => {
  const { status, notes } = req.body || {};
  if (!['verified', 'rejected'].includes(status)) throw new AppError('status must be verified|rejected', 400);
  const request = await get<any>('SELECT user_id FROM verification_requests WHERE id = ?', [Number(req.params.id) || 0]);
  if (!request) throw new AppError('Request not found', 404);
  await run('UPDATE verification_requests SET status = ?, admin_notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [status, notes || null, req.params.id]);
  await run('UPDATE users SET verification_status = ?, is_verified = ? WHERE id = ?',
    [status, status === 'verified' ? 1 : 0, request.userId]);
  res.json({ success: true });
});

/* ── /api/products — general creator store, backed by bst_products ─────────
 * (2026-10-08: the client store previously read/wrote a Firestore `products`
 * collection on the suspended GCP project. Manually-created products now live
 * on the same shelf the BST agents stock, created_by='creator'.) */
router.get('/products', async (req, res) => {
  const me = viewerId(req);
  const rows = await all<any>(`${PRODUCT} WHERE p.status = 'published' ORDER BY p.created_at DESC LIMIT 200`);
  // Unfinished listings are shown to the person who can finish them, and to nobody else.
  res.json(await shapeProducts(rows.filter((p) => !missingFile(p) || (me && p.userId === me))));
});
router.get('/products/artist/:artistId', async (req, res) => {
  const rows = await all<any>(`${PRODUCT} WHERE p.user_id = ? AND p.status = 'published' ORDER BY p.created_at DESC`, [req.params.artistId]);
  res.json(await shapeProducts(rows.filter((p) => !missingFile(p) || p.userId === viewerId(req))));
});
router.get('/products/:id', async (req, res) => {
  const p = await get<any>(`${PRODUCT} WHERE p.id = ?`, [req.params.id]);
  if (!p) throw new AppError('Product not found', 404);
  res.json((await shapeProducts([p]))[0]);
});
router.post('/products', authenticateToken, async (req: AuthRequest, res) => {
  const { name, title, description, price, kind, type, trackIds, imageUrl } = req.body || {};
  const pname = String(name || title || '').slice(0, 200);
  if (!pname) throw new AppError('name is required', 400);
  const id = `prod_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  await run(
    `INSERT INTO bst_products (id, user_id, kind, name, description, price, source, track_ids, status, created_by, published_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'published', 'creator', CURRENT_TIMESTAMP)`,
    [id, uid(req), kind || type || 'digital', pname, description || null, Number(price) || 0,
     imageUrl || null, JSON.stringify(trackIds || [])]
  );
  res.json({ id, success: true });
});
router.patch('/products/:id', authenticateToken, async (req: AuthRequest, res) => {
  const p = await get<any>('SELECT * FROM bst_products WHERE id = ? AND user_id = ?', [req.params.id, uid(req)]);
  if (!p) throw new AppError('Product not found', 404);
  const { name, description, price, status, kind } = req.body || {};
  await run('UPDATE bst_products SET name = ?, description = ?, price = ?, status = ?, kind = ? WHERE id = ?',
    [name ?? p.name, description ?? p.description, price ?? p.price, status ?? p.status, kind ?? p.kind, req.params.id]);
  res.json({ success: true });
});
router.delete('/products/:id', authenticateToken, async (req: AuthRequest, res) => {
  const p = await get<any>('SELECT id FROM bst_products WHERE id = ? AND user_id = ?', [req.params.id, uid(req)]);
  if (!p) throw new AppError('Product not found', 404);
  await run('DELETE FROM bst_products WHERE id = ?', [req.params.id]);
  res.json({ success: true });
});

/* ── /api/products/:id/file — what the buyer receives ─────────────────── */
router.post('/products/:id/file', authenticateToken, productFileUpload, async (req: AuthRequest, res) => {
  if (!req.file) throw new AppError((req as any).uploadProblem || 'No file uploaded', 400);
  const local = req.file.path;
  try {
    const p = await get<any>('SELECT id FROM bst_products WHERE id = ? AND user_id = ?', [req.params.id, uid(req)]);
    if (!p) throw new AppError('Product not found', 404);
    // Kept only in durable storage: this server's own disk is wiped on every deploy, and buyers come back later.
    if (!getGCSBucket()) throw new AppError('File storage is not set up yet', 503);
    const url = await uploadToGCS(local, `product-files/${uid(req)}/${path.basename(local)}`);
    await run('UPDATE bst_products SET file_url = ?, file_name = ? WHERE id = ?', [url, req.file.originalname.slice(0, 200), p.id]);
    res.json({ success: true, fileName: req.file.originalname });
  } finally { fs.unlink(local, () => {}); }
});

/* ── /api/products/image — upload a product image (GCS with local fallback) ── */
router.post('/products/image', authenticateToken, productUpload, async (req: AuthRequest, res) => {
  if (!req.file) throw new AppError((req as any).uploadProblem || 'No file uploaded', 400);
  const fileExt = path.extname(req.file.originalname) || '.jpg';
  const fileName = `${uid(req)}_${Date.now()}${fileExt}`;
  let imageUrl = '';
  const bucketName = getGCSBucket();
  if (bucketName) {
    try {
      imageUrl = await uploadToGCS(req.file.path, `products/${fileName}`);
      fs.unlinkSync(req.file.path);
    } catch (err) {
      console.error('Failed to upload product image to GCS:', err);
      const productsDir = getWritablePath('uploads/products');
      if (!fs.existsSync(productsDir)) fs.mkdirSync(productsDir, { recursive: true });
      fs.renameSync(req.file.path, getWritablePath(path.join('uploads/products', fileName)));
      imageUrl = `/uploads/products/${fileName}`;
    }
  } else {
    const productsDir = getWritablePath('uploads/products');
    if (!fs.existsSync(productsDir)) fs.mkdirSync(productsDir, { recursive: true });
    fs.renameSync(req.file.path, getWritablePath(path.join('uploads/products', fileName)));
    imageUrl = `/uploads/products/${fileName}`;
  }
  res.json({ imageUrl, success: true });
});

/* ── /api/sales/mine — seller or buyer sales history ───────────────────── */
router.get('/sales/mine', authenticateToken, async (req: AuthRequest, res) => {
  const role = req.query.role === 'buyer' ? 'buyer_id' : 'seller_id';
  const rows = await all(
    `SELECT s.*, p.name as product_name, p.kind as product_kind, t.title as track_title FROM bst_sales s
     LEFT JOIN bst_products p ON p.id = s.product_id
     LEFT JOIN tracks t ON t.id = s.track_id
     WHERE s.${role} = ? ORDER BY s.created_at DESC`, [uid(req)]).catch(() => []);
  res.json(rows || []);
});

/* ── public smart-link lookup by slug (was a client Firestore query) ───── */
router.get('/distribution/smart-links/slug/:slug', async (req, res) => {
  const link = await get('SELECT * FROM smart_links WHERE slug = ?', [req.params.slug]);
  if (!link) throw new AppError('Release not found', 404);
  res.json(link);
});

export default router;
