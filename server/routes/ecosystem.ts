/**
 * V12 ECOSYSTEM LINK — SonicStream's implementation of the shared V12 signed bus.
 *
 * The hub registry (v12multimedia.com /api/ecosystem/registry) has always listed SonicStream as
 * "integrated: POST /api/ecosystem/ping · /handoff · /webhook", but none of those routes existed.
 * This file is that integration, using the hub's bus.ts / webhooks.ts verbatim (server/ecosystem/).
 *
 * Inbound (service token in x-v12-service-token, audience "sonicstream"):
 *   POST /api/ecosystem/ping      scope "ping"          connectivity handshake
 *   POST /api/ecosystem/handoff   scope "user:handoff"  SSO: a V12 user gets a SonicStream session
 *   POST /api/ecosystem/webhook   V12-Signature         peer events (stored, de-duplicated, reacted to)
 *   GET  /api/ecosystem/status    public                which peers are configured — never a secret
 * Creator-facing (SonicStream session):
 *   POST /api/ecosystem/radiusiq/promote   draft a RadiusIQ proximity campaign for one of MY events
 *   GET  /api/ecosystem/radiusiq/stats     nearby visits / offers claimed / redeemed for MY promoted events
 *
 * Keys follow the hub convention: V12_<APP>_URL, V12_<APP>_KEY, V12_<APP>_WEBHOOK_SECRET with
 * V12_SERVICE_KEY / V12_WEBHOOK_SECRET / ECOSYSTEM_SECRET fallbacks. Inbound uses V12_SONICSTREAM_KEY /
 * V12_SONICSTREAM_WEBHOOK_SECRET. Nothing configured → inbound routes fail CLOSED (503).
 */
import crypto from 'crypto';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { verifyServiceToken, signServiceToken, EcosystemAuthError, httpStatusFor, type ServiceClaims } from '../ecosystem/bus.js';
import { verifyWebhook, WebhookError, SIGNATURE_HEADER } from '../ecosystem/webhooks.js';
import { rejectReason } from '../ecosystem/v12os.js';
import { SONICWAVE_STUDIO, sonicWaveLink } from '../ecosystem/sonicwave.js';
import { authenticateToken, type AuthRequest } from '../domains/identity/auth.js';
import { JWTService } from '../domains/identity/jwt.service.js';
import { notify } from '../domains/social/notification.service.js';
import { get, run, all } from '../db.js';
import { AppError } from '../middleware/error.js';

export const SELF_ID = 'sonicstream';
export const KNOWN_PEERS = ['v12-multimedia', 'radius-iq', 'v12-os', 'orion-prime', 'ceos', 'nexion', 'rmpm', 'sociofy', 'v12-apex-atlas', 'sonicwave', 'sonic-visual', 'showcase-hub'];

export const envSegment = (id: string) => id.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const first = (...v: (string | undefined)[]) => v.find(x => !!x && x.length > 0);
export function resolvePeer(id: string, env: NodeJS.ProcessEnv = process.env) {
  const S = envSegment(id);
  return {
    id,
    url: first(env[`V12_${S}_URL`]),
    key: first(env[`V12_${S}_KEY`], env.V12_SERVICE_KEY, env.ECOSYSTEM_SECRET),
    webhookSecret: first(env[`V12_${S}_WEBHOOK_SECRET`], env.V12_WEBHOOK_SECRET, env.ECOSYSTEM_SECRET),
  };
}

/** Signed call to a peer; the request rides in the token's `data` (bus contract). */
export async function callPeer(peerId: string, path: string, scope: string[], data?: Record<string, unknown>): Promise<{ status: number; body: any }> {
  const p = resolvePeer(peerId);
  if (!p.url || !p.key) return { status: 503, body: { error: 'peer_unconfigured', peer: peerId } };
  const token = signServiceToken(p.key, { iss: SELF_ID, aud: peerId, scope, data });
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const r = await fetch(`${p.url.replace(/\/$/, '')}${path}`, { method: 'POST', signal: ctrl.signal, headers: { 'content-type': 'application/json', 'x-v12-service-token': token }, body: '{}' });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  } catch (e: any) {
    return { status: 502, body: { error: 'peer_unreachable', peer: peerId, message: e?.name === 'AbortError' ? 'timeout' : 'network error' } };
  } finally { clearTimeout(t); }
}

type EcoRequest = Request & { svc?: ServiceClaims };
function requireServiceToken(scope: string) {
  return (req: EcoRequest, res: Response, next: NextFunction) => {
    const key = resolvePeer(SELF_ID).key;
    if (!key) return res.status(503).json({ error: 'ecosystem_disabled', message: 'V12_SONICSTREAM_KEY (or V12_SERVICE_KEY) is not configured.' });
    const token = req.headers['x-v12-service-token'];
    if (typeof token !== 'string' || !token) return res.status(401).json({ error: 'no_service_token' });
    try {
      req.svc = verifyServiceToken(key, token, { aud: SELF_ID, scope });
      if (!KNOWN_PEERS.includes(req.svc.iss)) return res.status(403).json({ error: 'service_token_rejected', code: 'UNKNOWN_ISSUER' });
      next();
    } catch (err) {
      // 401 means "we do not believe you"; 403 means "we do, and the answer
      // is no". Answering 403 to a token signed with alg:none would confirm
      // to whoever sent it that the issuer they guessed is a real app.
      const code = err instanceof EcosystemAuthError ? err.code : 'INVALID';
      return res.status(httpStatusFor(code)).json({ error: 'service_token_rejected', code });
    }
  };
}

const OWN_KEY: Record<string, string | undefined> = Object.assign(Object.create(null), {
  sonicwave: 'V12_SONICWAVE_WEBHOOK_SECRET',
  'orion-prime': 'V12_ORION_PRIME_WEBHOOK_SECRET',
  'v12-apex-atlas': 'V12_V12_APEX_ATLAS_WEBHOOK_SECRET',
  'bst-agent': 'V12_BST_AGENT_WEBHOOK_SECRET',
  showcasehub: 'V12_LINK_SHOWCASEHUB_KEY',
  sociofy: 'V12_LINK_SOCIOFY_KEY',
  ceos: 'V12_LINK_CEOS_KEY', // V12_CEOS_WEBHOOK_SECRET is already in use for the older CEOS channel
});

/** Signed webhook receiver. Mounted BEFORE express.json in server.ts — the signature is over raw bytes. */
export async function ecosystemWebhookHandler(req: Request, res: Response) {
  const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body ?? '');
  let event: any = {};
  try { event = JSON.parse(raw); } catch { /* non-JSON allowed */ }
  // These apps each have a key of their own, so a message naming one of them can only have come from it. The claimed
  // source only picks which key to test; nothing is believed until the signature below checks out.
  const ownKey = OWN_KEY[String(event?.source)];
  // Until its own key is set, CEOS keeps working on the shared one it has always used.
  const secret = ownKey && (event.source !== 'ceos' || process.env[ownKey]) ? process.env[ownKey] : resolvePeer(SELF_ID).webhookSecret;
  if (!secret) return res.status(503).json({ error: 'webhook_unconfigured' });
  const header = req.headers[SIGNATURE_HEADER];
  if (typeof header !== 'string') return res.status(401).json({ error: 'missing_signature' });
  try { verifyWebhook(secret, raw, header); } catch (err) {
    return res.status(403).json({ error: 'webhook_rejected', code: err instanceof WebhookError ? err.code : 'INVALID' });
  }
  const id = String(event?.id || crypto.createHash('sha256').update(raw).digest('hex')).slice(0, 120);
  const type = String(event?.type || 'unknown').slice(0, 80);
  const source = String(event?.source || 'unknown').slice(0, 60);
  try {
    const dup = await get<any>('SELECT id FROM ecosystem_inbox WHERE id = ?', [id]);
    if (dup) return res.json({ received: true, type, duplicate: true });
    await run('INSERT INTO ecosystem_inbox (id, source, event_type, payload_json, received_at) VALUES (?, ?, ?, ?, ?)', [id, source, type, raw.slice(0, 65536), new Date().toISOString()]);
    await reactToEvent(type, event).catch((e: any) => console.error('[ecosystem] reaction failed:', e?.message));
    res.json({ received: true, type, duplicate: false });
  } catch (e: any) {
    console.error('[ecosystem] webhook store failed:', e?.message);
    res.status(500).json({ error: 'store_failed' }); // sender retries
  }
}

/** Reactions to peer events. RadiusIQ: tell the creator when their local promo draft exists. */
async function reactToEvent(type: string, event: any) {
  if (type === 'radiusiq.campaign.created') {
    const agg = String(event?.aggregate?.id || '');
    const m = /^eco_sonicstream_(.+)$/.exec(agg);
    if (!m) return;
    const link = await get<any>("SELECT event_id, user_id FROM ecosystem_links WHERE peer = 'radius-iq' AND external_ref = ?", [m[1]]);
    if (link?.userId) await notify(link.userId, 'radiusiq_campaign', 'Your RadiusIQ local promo draft is ready — review and launch it in RadiusIQ.');
  }
}

const router = Router();

router.get('/status', (_req, res) => {
  const self = resolvePeer(SELF_ID);
  res.json({
    app: SELF_ID,
    inbound: { serviceTokens: !!self.key, webhooks: !!self.webhookSecret },
    peers: KNOWN_PEERS.map(id => { const p = resolvePeer(id); return { id, url: p.url ?? null, canCall: !!(p.url && p.key) }; }).filter(p => p.url),
    scopes: ['ping', 'user:handoff'],
  });
});

router.post('/ping', requireServiceToken('ping'), (req: EcoRequest, res) => {
  res.json({ ok: true, app: SELF_ID, from: req.svc!.iss, time: new Date().toISOString(), message: `SonicStream acknowledges ${req.svc!.iss}. Ecosystem link healthy.` });
});

router.post('/handoff', requireServiceToken('user:handoff'), async (req: EcoRequest, res) => {
  const d = (req.svc!.data || {}) as { email?: string; name?: string };
  const email = String(d.email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'missing_profile', message: 'handoff token must carry { email, name }' });
  let user = await get<any>('SELECT * FROM users WHERE LOWER(email) = ?', [email]);
  let created = false;
  if (!user) {
    const uid = 'u_' + crypto.randomUUID().replace(/-/g, '');
    // Unusable password marker (never a bcrypt hash): /login can't match it and /register refuses the
    // email as taken, so an SSO-created account can't be claimed by someone registering that address.
    const marker = `!v12-sso:${req.svc!.iss}:${crypto.randomBytes(18).toString('hex')}`;
    await run(
      `INSERT INTO users (id, email, name, password, user_type, is_pro, subscription_tier, email_verified, onboarded) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [uid, email, String(d.name || email.split('@')[0]).slice(0, 80), marker, 'creator', false, 'free', true, 0]
    );
    user = await get<any>('SELECT * FROM users WHERE id = ?', [uid]);
    created = true;
  }
  const token = JWTService.generateToken({ uid: user.id, email: user.email, type: 'access' }, '7d');
  res.json({ ok: true, token, user: { id: user.id, email: user.email, name: user.name }, created });
});

/** V12 OS → SonicStream, over V12 OS's signed transit bus. Read-only: it answers with totals and changes nothing. */
router.post(['/v12-os', '/v12-os/*'], async (req, res) => {
  const reason = rejectReason(req.headers, req.body || {});
  if (reason) return res.status(reason === 'channel-not-established' ? 503 : 401).json({ dropped: true, reason });
  const n = async (sql: string) => Number((await get<any>(sql))?.n ?? 0);
  res.json({
    ok: true, app: SELF_ID, correlation: req.headers['x-v12-correlation'], time: new Date().toISOString(),
    totals: {
      members: await n('SELECT COUNT(*) AS n FROM users'),
      activeSubscriptions: await n("SELECT COUNT(*) AS n FROM users WHERE subscription_status = 'active'"),
      completedSales: await n("SELECT COUNT(*) AS n FROM bst_sales WHERE status = 'completed'"),
    },
  });
});

/* ── Creator → RadiusIQ: promote one of MY events to people nearby ─────────── */
router.post('/radiusiq/promote', authenticateToken, async (req: AuthRequest, res) => {
  const b = req.body || {};
  const ev = await get<any>('SELECT * FROM events WHERE id = ?', [b.eventId]);
  if (!ev) return res.status(404).json({ error: 'Event not found' });
  if (ev.organizerId !== req.user?.id) return res.status(403).json({ error: 'You can only promote your own events' });
  const latitude = Number(b.latitude ?? ev.lat), longitude = Number(b.longitude ?? ev.lng);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || (latitude === 0 && longitude === 0)) {
    return res.status(400).json({ error: 'The venue location (latitude/longitude) is required' });
  }
  const zipCode = String(b.zipCode || '').trim();
  if (!/^\d{5}$/.test(zipCode)) return res.status(400).json({ error: 'A 5-digit ZIP code for the venue is required' });
  const user = await get<any>('SELECT email, name FROM users WHERE id = ?', [req.user!.id]);
  const externalRef = `event:${ev.id}`;
  const when = ev.date ? new Date(ev.date) : null;
  const description = String(b.description || ev.description || `${ev.title} live${ev.venue ? ` at ${ev.venue}` : ''}${when && !isNaN(+when) ? ` on ${when.toDateString()}` : ''}. Tickets on SonicStream.`).slice(0, 1000);
  const r = await callPeer('radius-iq', '/api/ecosystem/promote', ['campaign:draft'], {
    creatorEmail: user?.email || req.user!.email, creatorName: String(user?.name || ev.artistName || 'SonicStream Creator').slice(0, 80),
    externalRef, title: String(ev.title || 'Live event').slice(0, 120), description: description.length >= 10 ? description : `${description} — live on SonicStream`,
    businessName: String([ev.venue, ev.artistName, user?.name].find((v: any) => typeof v === 'string' && v.trim().length >= 2) || 'SonicStream Live').trim().slice(0, 80), category: 'Entertainment',
    latitude, longitude, radiusMiles: Math.min(Math.max(Number(b.radiusMiles) || 2, 0.5), 10), zipCode,
  });
  if (r.status >= 200 && r.status < 300 && r.body?.campaignId) {
    await run(
      `INSERT INTO ecosystem_links (peer, external_ref, event_id, user_id, remote_id, status, created_at) VALUES ('radius-iq', ?, ?, ?, ?, ?, ?)
       ON CONFLICT (peer, external_ref) DO UPDATE SET remote_id = excluded.remote_id, status = excluded.status`,
      [externalRef, ev.id, req.user!.id, String(r.body.campaignId), String(r.body.status || 'Paused'), new Date().toISOString()]
    );
    return res.status(r.status).json({ ok: true, campaignId: r.body.campaignId, status: r.body.status, deduplicated: !!r.body.deduplicated, radiusMiles: r.body.radiusMiles, next: r.body.next });
  }
  // Pass through RadiusIQ's reason (compliance, territory, plan) so the creator knows what to fix.
  res.status(r.status === 503 ? 503 : r.status >= 400 && r.status < 500 ? r.status : 502).json({ error: r.body?.error || 'radiusiq_error', message: r.body?.message || (Array.isArray(r.body?.issues) ? r.body.issues.join('; ') : undefined), findings: r.body?.findings });
});

router.get('/radiusiq/stats', authenticateToken, async (req: AuthRequest, res) => {
  const links = await all<any>("SELECT external_ref, event_id, remote_id, status FROM ecosystem_links WHERE peer = 'radius-iq' AND user_id = ?", [req.user!.id]).catch(() => []);
  if (!links?.length) return res.json({ campaigns: [] });
  const r = await callPeer('radius-iq', '/api/ecosystem/campaign-stats', ['campaign:read'], { externalRefs: links.map((l: any) => l.externalRef) });
  if (r.status !== 200) return res.status(r.status === 503 ? 503 : 502).json({ error: r.body?.error || 'radiusiq_error' });
  const byRef = new Map((r.body.campaigns || []).map((c: any) => [c.externalRef, c]));
  res.json({ campaigns: links.map((l: any) => ({ eventId: l.eventId, ...(byRef.get(l.externalRef) as object || { found: false }) })) });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * V12 Ecosystem Connect — identity / registry / entitlements layer (2026-12).
 * Complements the signed bus above. The bus is how peers call SonicStream
 * (inbound /ping, /handoff, /webhook). This is the OUTBOUND side: the shared app
 * registry, a user's entitlements, a short-lived SSO handoff token to OPEN
 * another app, and admin connect/disconnect. Same router, same /api/ecosystem mount.
 * ═══════════════════════════════════════════════════════════════════════════ */

export interface V12App { slug: string; name: string; category: string; url: string; blurb: string; /** Everyone may open it: it has its own free sign-up, and never receives our login token. */ open?: boolean; }

// Stable slugs are the shared entitlement + SSO key. Replace each url with the
// app's real production domain as it gets one.
export const V12_APPS: V12App[] = [
  { slug: 'v12multimedia', name: 'V12 Multimedia',       category: 'Hub',          url: 'https://v12multimedia.com', open: true,          blurb: 'The V12 hub: bundles, resources and every app.' },
  { slug: 'sonicstream', name: 'SonicStream',            category: 'Creator',      url: 'https://v12sonicstream.com',                     blurb: 'Music, marketplace & creator business OS.' },
  { slug: 'sonicwave',   name: 'SonicWave',              category: 'Studio',       url: SONICWAVE_STUDIO, open: true,                     blurb: 'AI music production DAW.' },
  { slug: 'sonicvisual', name: 'Sonic Visual',           category: 'Studio',       url: 'https://v12sonicvisual.com',                    blurb: 'AI video & visual generation.' },
  { slug: 'sonicdesign', name: 'Sonic Design Studio',    category: 'Studio',       url: 'https://v12-sonicdesign-studio.onrender.com',    blurb: 'Design & brand studio.' },
  { slug: 'datavist',    name: 'DataVist',               category: 'Intelligence', url: 'https://datavist.onrender.com',                  blurb: 'Data & analytics intelligence.' },
  { slug: 'sociofy',     name: 'Sociofy',                category: 'Social',       url: 'https://sociofy.si',                   blurb: 'Social growth platform.' },
  { slug: 'nexion',      name: 'Nexion',                 category: 'Platform',     url: 'https://nexion-platform.onrender.com',           blurb: 'Nexion platform.' },
  { slug: 'ceos',        name: 'CEOS',                   category: 'Business',     url: 'https://v12ceos.com',                      blurb: 'Executive operations suite.' },
  { slug: 'orion',       name: 'Orion Prime',            category: 'AIOS',         url: 'https://orionprime.digital',               blurb: 'Governed AI agent operating system.' },
  { slug: 'v12os',       name: 'V12 OS',                 category: 'Core',         url: 'https://v12-os.onrender.com',                    blurb: 'The V12 operating core.' },
  { slug: 'apexatlas',   name: 'V12 Apex Atlas',         category: 'Intelligence', url: 'https://v12apexatlas.com',            blurb: 'Market intelligence atlas.' },
  { slug: 'nrgos',       name: 'NRG-OS',                 category: 'Core',         url: 'https://nrg-os.onrender.com',                    blurb: 'Operations OS.' },
  { slug: 'bstagent',    name: 'BST Agent',              category: 'Finance',      url: 'https://bstagent.si',          blurb: 'Automated trading agent.' },
  { slug: 'imperium',    name: 'Imperium: Dawn of Ruins',category: 'Game',         url: 'https://imperium-client.onrender.com',           blurb: 'Strategy game.' },
  { slug: 'radiusiq',    name: 'RadiusIQ',               category: 'Marketing',    url: 'https://radiusiq.online',          blurb: 'Proximity marketing.' },
  { slug: 'rbgrand',     name: 'R&B Grand Event Center', category: 'Events',       url: 'https://rbgrand-web.onrender.com',               blurb: 'Event center & bookings.' },
  { slug: 'showcasehub', name: 'Showcase Hub',           category: 'Showcase',     url: 'https://v12showcasehub.com',               blurb: 'Ecosystem showcase hub.' },
];

const bySlug = (slug: string) => V12_APPS.find((a) => a.slug === slug);

let connectTableEnsured = false;
async function ensureConnectTable() {
  if (connectTableEnsured) return;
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
    connectTableEnsured = true;
  } catch (err) {
    console.warn('[Ecosystem] Could not ensure ecosystem_connections table:', err);
  }
}

/** Apps a user can open: admins get all; everyone is entitled to sonicstream
 *  (they are here); the rest come from ecosystem_connections. */
async function entitledSlugs(userId: string, isAdmin: boolean): Promise<Set<string>> {
  await ensureConnectTable();
  if (isAdmin) return new Set(V12_APPS.map((a) => a.slug));
  const rows = await all<any>(
    "SELECT app_slug FROM ecosystem_connections WHERE user_id = ? AND status = 'active'",
    [userId]
  ).catch(() => []);
  const set = new Set<string>((rows || []).map((r: any) => r.appSlug || r.app_slug));
  set.add('sonicstream');
  V12_APPS.filter((a) => a.open).forEach((a) => set.add(a.slug));
  return set;
}

router.get('/apps', (_req, res) => {
  res.json({ apps: V12_APPS });
});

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

router.post('/sso', authenticateToken, async (req: AuthRequest, res) => {
  const slug = String(req.body?.app || '').trim();
  const app = bySlug(slug);
  if (!app) throw new AppError('Unknown app', 404);
  if (slug === 'sonicwave') {
    return res.json({ url: sonicWaveLink(await get<any>('SELECT id, email, name, email_verified FROM users WHERE id = ?', [req.user!.id])) });
  }
  if (app.open) return res.json({ url: app.url });
  const user = await get<any>('SELECT user_type FROM users WHERE id = ?', [req.user?.id]);
  const isAdmin = user?.userType === 'admin';
  const ent = await entitledSlugs(String(req.user?.id || ''), isAdmin);
  if (!ent.has(slug)) throw new AppError('You do not have access to this app yet', 403);
  // `aud: v12-ecosystem` marks a cross-app handoff token. Apps that don't verify
  // audience ignore it; apps that do (e.g. RM PM) accept this audience.
  const token = JWTService.generateToken(
    { uid: String(req.user!.id), email: String(req.user!.email || ''), type: 'access', aud: 'v12-ecosystem' } as any,
    '5m'
  );
  const sep = app.url.includes('?') ? '&' : '?';
  res.json({ token, url: `${app.url}${sep}v12_sso=${encodeURIComponent(token)}` });
});

router.post('/connect', authenticateToken, async (req: AuthRequest, res) => {
  const me = await get<any>('SELECT user_type FROM users WHERE id = ?', [req.user?.id]);
  if (me?.userType !== 'admin') throw new AppError('Admin only', 403);
  await ensureConnectTable();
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
  await ensureConnectTable();
  const slug = String(req.body?.app || '').trim();
  const userId = String(req.body?.userId || req.user?.id);
  await run("UPDATE ecosystem_connections SET status = 'revoked' WHERE user_id = ? AND app_slug = ?", [userId, slug]);
  res.json({ success: true });
});

export default router;
