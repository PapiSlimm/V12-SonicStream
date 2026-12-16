/**
 * V12 Ecosystem Connect (2026-12) — cross-app identity + entitlements.
 *
 * SonicStream is the reference node and the entitlements authority. Because every
 * V12 app verifies JWTs with the SAME shared JWT_SECRET (HS256) and auto-provisions
 * a local user from any valid token (see domains/identity/auth.ts), a token minted
 * here is accepted by every other app — that is the SSO foundation.
 *
 * Endpoints:
 *   GET  /api/ecosystem/apps          — public registry of V12 apps.
 *   GET  /api/ecosystem/entitlements  — which apps the signed-in user can open.
 *   POST /api/ecosystem/sso           — mint a short-lived handoff token for an
 *                                       entitled app ({ app }), returns an open URL.
 *   POST /api/ecosystem/connect       — (admin) grant a user access to an app.
 *   POST /api/ecosystem/disconnect    — (admin) revoke it.
 *
 * Paid "Ecosystem Connect" ($49/mo per app) + bundle grants are Phase 2 — this
 * foundation is billing-agnostic so it ships safely now.
 */
import { Router } from 'express';
import crypto from 'crypto';
import { authenticateToken, AuthRequest } from '../domains/identity/auth.js';
import { JWTService } from '../domains/identity/jwt.service.js';
import { all, get, run } from '../db.js';
import { AppError } from '../middleware/error.js';

const router = Router();

export interface V12App {
  slug: string;
  name: string;
  category: string;
  url: string;
  blurb: string;
}

/**
 * The ecosystem registry. `slug` is the stable entitlement + SSO key every app
 * agrees on — never change a slug once live. Replace each `url` with the app's
 * real production domain as it gets one (onrender URLs are placeholders).
 */
export const V12_APPS: V12App[] = [
  { slug: 'sonicstream', name: 'SonicStream',            category: 'Creator',      url: 'https://v12sonicstream.com',                     blurb: 'Music, marketplace & creator business OS.' },
  { slug: 'sonicwave',   name: 'SonicWave',              category: 'Studio',       url: 'https://sonicwave.onrender.com',                 blurb: 'AI music production DAW.' },
  { slug: 'sonicvisual', name: 'Sonic Visual',           category: 'Studio',       url: 'https://v12-sonicvisual.onrender.com',           blurb: 'AI video & visual generation.' },
  { slug: 'sonicdesign', name: 'Sonic Design Studio',    category: 'Studio',       url: 'https://v12-sonicdesign-studio.onrender.com',    blurb: 'Design & brand studio.' },
  { slug: 'datavist',    name: 'DataVist',               category: 'Intelligence', url: 'https://datavist.onrender.com',                  blurb: 'Data & analytics intelligence.' },
  { slug: 'sociofy',     name: 'Sociofy',                category: 'Social',       url: 'https://sociofy.onrender.com',                   blurb: 'Social growth platform.' },
  { slug: 'nexion',      name: 'Nexion',                 category: 'Platform',     url: 'https://nexion-platform.onrender.com',           blurb: 'Nexion platform.' },
  { slug: 'ceos',        name: 'CEOS',                   category: 'Business',     url: 'https://ceos.onrender.com',                      blurb: 'Executive operations suite.' },
  { slug: 'orion',       name: 'Orion Prime',            category: 'AIOS',         url: 'https://orion-prime.onrender.com',               blurb: 'Governed AI agent operating system.' },
  { slug: 'v12os',       name: 'V12 OS',                 category: 'Core',         url: 'https://v12-os.onrender.com',                    blurb: 'The V12 operating core.' },
  { slug: 'apexatlas',   name: 'V12 Apex Atlas',         category: 'Intelligence', url: 'https://v12-apex-atlas.onrender.com',            blurb: 'Market intelligence atlas.' },
  { slug: 'nrgos',       name: 'NRG-OS',                 category: 'Core',         url: 'https://nrg-os.onrender.com',                    blurb: 'Operations OS.' },
  { slug: 'bstagent',    name: 'BST Agent',              category: 'Finance',      url: 'https://bst-agent-of-v12.onrender.com',          blurb: 'Automated trading agent.' },
  { slug: 'imperium',    name: 'Imperium: Dawn of Ruins',category: 'Game',         url: 'https://imperium-client.onrender.com',           blurb: 'Strategy game.' },
  { slug: 'radiusiq',    name: 'RadiusIQ',               category: 'Marketing',    url: 'https://radiusiq-staging.onrender.com',          blurb: 'Proximity marketing.' },
  { slug: 'rbgrand',     name: 'R&B Grand Event Center', category: 'Events',       url: 'https://rbgrand-web.onrender.com',               blurb: 'Event center & bookings.' },
  { slug: 'showcasehub', name: 'Showcase Hub',           category: 'Showcase',     url: 'https://showcasehub.onrender.com',               blurb: 'Ecosystem showcase hub.' },
];

const bySlug = (slug: string) => V12_APPS.find((a) => a.slug === slug);

let tableEnsured = false;
async function ensureTable() {
  if (tableEnsured) return;
  try {
    await run(`
      CREATE TABLE IF NOT EXISTS ecosystem_connections (
        id VARCHAR(255) PRIMARY KEY,
        user_id VARCHAR(255) NOT NULL,
        app_slug VARCHAR(80) NOT NULL,
        status VARCHAR(40) DEFAULT 'active',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `).catch(() => {});
    tableEnsured = true;
  } catch (err) {
    console.warn('[Ecosystem] Could not ensure ecosystem_connections table:', err);
  }
}

/** Apps the user can open: admins get all; everyone is entitled to the app they
 *  are signed into (sonicstream); the rest come from ecosystem_connections. */
async function entitledSlugs(userId: string, isAdmin: boolean): Promise<Set<string>> {
  await ensureTable();
  if (isAdmin) return new Set(V12_APPS.map((a) => a.slug));
  const rows = await all<any>(
    "SELECT app_slug FROM ecosystem_connections WHERE user_id = ? AND status = 'active'",
    [userId]
  ).catch(() => []);
  const set = new Set<string>((rows || []).map((r: any) => r.appSlug || r.app_slug));
  set.add('sonicstream'); // you are here
  return set;
}

/* ── public registry ──────────────────────────────────────────────────── */
router.get('/apps', (_req, res) => {
  res.json({ apps: V12_APPS });
});

/* ── the signed-in user's entitlements ────────────────────────────────── */
router.get('/entitlements', authenticateToken, async (req: AuthRequest, res) => {
  const user = await get<any>('SELECT user_type, subscription_tier FROM users WHERE id = ?', [req.user?.id]);
  const isAdmin = user?.userType === 'admin';
  const ent = await entitledSlugs(String(req.user?.id || ''), isAdmin);
  res.json({
    tier: user?.subscriptionTier || 'free',
    isAdmin,
    apps: V12_APPS.map((a) => ({ ...a, entitled: ent.has(a.slug) })),
  });
});

/* ── mint a short-lived SSO handoff token for an entitled app ──────────── */
router.post('/sso', authenticateToken, async (req: AuthRequest, res) => {
  const slug = String(req.body?.app || '').trim();
  const app = bySlug(slug);
  if (!app) throw new AppError('Unknown app', 404);

  const user = await get<any>('SELECT user_type FROM users WHERE id = ?', [req.user?.id]);
  const isAdmin = user?.userType === 'admin';
  const ent = await entitledSlugs(String(req.user?.id || ''), isAdmin);
  if (!ent.has(slug)) throw new AppError('You do not have access to this app yet', 403);

  // Same JWT_SECRET → valid at the target app, which shadow-creates the user.
  // `aud: v12-ecosystem` marks this as a cross-app handoff token. Apps that don't
  // verify audience ignore it; apps that do (e.g. RM PM) accept this audience.
  const token = JWTService.generateToken(
    { uid: String(req.user!.id), email: String(req.user!.email || ''), type: 'access', aud: 'v12-ecosystem' } as any,
    '5m'
  );
  const sep = app.url.includes('?') ? '&' : '?';
  res.json({ token, url: `${app.url}${sep}v12_sso=${encodeURIComponent(token)}` });
});

/* ── admin: grant / revoke a connection (paid flow is Phase 2) ─────────── */
router.post('/connect', authenticateToken, async (req: AuthRequest, res) => {
  const me = await get<any>('SELECT user_type FROM users WHERE id = ?', [req.user?.id]);
  if (me?.userType !== 'admin') throw new AppError('Admin only', 403);
  await ensureTable();
  const slug = String(req.body?.app || '').trim();
  if (!bySlug(slug)) throw new AppError('Unknown app', 404);
  const userId = String(req.body?.userId || req.user?.id);
  const existing = await get<any>('SELECT id FROM ecosystem_connections WHERE user_id = ? AND app_slug = ?', [userId, slug]);
  if (existing) {
    await run("UPDATE ecosystem_connections SET status = 'active' WHERE id = ?", [existing.id]);
  } else {
    await run('INSERT INTO ecosystem_connections (id, user_id, app_slug, status) VALUES (?, ?, ?, ?)',
      [`ec_${crypto.randomUUID().replace(/-/g, '')}`, userId, slug, 'active']);
  }
  res.json({ success: true, app: slug, userId });
});

router.post('/disconnect', authenticateToken, async (req: AuthRequest, res) => {
  const me = await get<any>('SELECT user_type FROM users WHERE id = ?', [req.user?.id]);
  if (me?.userType !== 'admin') throw new AppError('Admin only', 403);
  await ensureTable();
  const slug = String(req.body?.app || '').trim();
  const userId = String(req.body?.userId || req.user?.id);
  await run("UPDATE ecosystem_connections SET status = 'revoked' WHERE user_id = ? AND app_slug = ?", [userId, slug]);
  res.json({ success: true });
});

export default router;
