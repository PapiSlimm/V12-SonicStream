/**
 * Self-hosted auth (2026-10-07) — SONIC AUTH.
 *
 * WHY: the platform's login ran entirely on Firebase Auth (client SDK) with the
 * server only verifying Firebase ID tokens. The Firebase project lives in the
 * suspended GCP account, so Google returns 503 and every sign-in loops forever.
 * These routes make the platform's own server the identity provider:
 * email + password, scrypt-hashed (Node stdlib — no new dependency), signed
 * with the app's own JWT_SECRET. Works with the existing `users.password`
 * column and the JWT path already present in authenticateToken.
 */
import { Router } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { run, get, transaction } from '../../db.js';
import { AppError } from '../../middleware/error.js';
import { JWTService, type JWTPayload } from './jwt.service.js';
import { authenticateToken, sessionIsLive, AuthRequest } from './auth.js';
import { loginBlocked, loginFailed, loginSucceeded, mayEmailReset } from '../../middleware/loginGuard.js';
import { config } from '../../config.js';
import { notifyEcosystem } from '../../ecosystem/hub.js';
import { sendEmail } from '../social/notification.service.js';
import { claimFounderSeat, promoteOwners } from './founders.js';

const router = Router();

/* ── password hashing (scrypt, stdlib) ─────────────────────────────────── */
const SCRYPT_N = 16384, SCRYPT_r = 8, SCRYPT_p = 1, KEYLEN = 64;

function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(password, salt, KEYLEN, { N: SCRYPT_N, r: SCRYPT_r, p: SCRYPT_p }, (err, dk) => {
      if (err) return reject(err);
      resolve(`scrypt$${SCRYPT_N}$${salt}$${dk.toString('hex')}`);
    });
  });
}

function verifyPassword(password: string, stored: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const [scheme, nStr, salt, hex] = String(stored).split('$');
      if (scheme !== 'scrypt' || !salt || !hex) return resolve(false);
      crypto.scrypt(password, salt, KEYLEN, { N: Number(nStr) || SCRYPT_N, r: SCRYPT_r, p: SCRYPT_p }, (err, dk) => {
        if (err) return resolve(false);
        const a = Buffer.from(hex, 'hex');
        resolve(a.length === dk.length && crypto.timingSafeEqual(a, dk));
      });
    } catch { resolve(false); }
  });
}

const noSuchUserHash = hashPassword(crypto.randomUUID());

const issueTokens = (uid: string, email: string) => ({
  token: JWTService.generateToken({ uid, email, type: 'access' }, '7d'),
  refreshToken: JWTService.generateToken({ uid, email, type: 'refresh' }, '30d'),
});

const publicUser = (u: any) => ({
  id: u.id, email: u.email, name: u.name, userType: u.userType,
  subscriptionTier: u.subscriptionTier, isPro: u.isPro,
  avatarUrl: u.avatarUrl ?? u.avatar_url ?? null,
  onboarded: u.onboarded === 0 ? 0 : 1,
  emailVerified: u.emailVerified ? 1 : 0,
});

/* ── email verification (2026-12-14) ──────────────────────────────────────
   New signups get email_verified=0 and a token; we email a confirm link.
   Non-blocking: nothing gates on email_verified, so this never stops a user
   from signing up or buying a plan. sendEmail no-ops cleanly if SMTP is unset. */
async function sendVerificationEmail(to: string, name: string, token: string): Promise<void> {
  const base = (config.APP_URL && !config.APP_URL.includes('localhost')) ? config.APP_URL.replace(/\/+$/, '') : 'https://v12sonicstream.com';
  const link = `${base}/verify-email?token=${encodeURIComponent(token)}`;
  const safeName = String(name || 'there').replace(/[<>]/g, '');
  const html = `
    <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:0 auto;background:#0b0f1a;color:#e5e7eb;border-radius:16px;overflow:hidden;border:1px solid #1f2937">
      <div style="padding:28px 28px 8px"><div style="font-weight:800;font-size:20px;letter-spacing:.04em;color:#fff">SonicStream</div></div>
      <div style="padding:8px 28px 28px">
        <h1 style="font-size:22px;color:#fff;margin:12px 0">Confirm your email</h1>
        <p style="color:#9ca3af;line-height:1.6">Hi ${safeName}, welcome to SonicStream. Confirm this email address to secure your account — you can keep using the site in the meantime.</p>
        <a href="${link}" style="display:inline-block;margin:18px 0;background:#10b981;color:#06251b;font-weight:800;text-decoration:none;padding:14px 22px;border-radius:12px">Confirm my email</a>
        <p style="color:#6b7280;font-size:12px;line-height:1.6">Or paste this link into your browser:<br><span style="color:#9ca3af">${link}</span></p>
        <p style="color:#6b7280;font-size:12px;margin-top:18px">If you didn't create a SonicStream account, you can ignore this email.</p>
      </div>
    </div>`;
  await sendEmail(to, 'Confirm your SonicStream email', html);
}

/* ── password reset (2026-12-30) ──────────────────────────────────────────
   The link carries a token signed with JWT_SECRET plus the CURRENT password hash. Changing the password
   changes the key, so a link works once, expires in an hour, and is useless as a login token. */
const resetKey = (passwordHash: string | null | undefined) => `${config.JWT_SECRET}:reset:${passwordHash ?? ''}`;
const siteBase = () => (config.APP_URL && !config.APP_URL.includes('localhost')) ? config.APP_URL.replace(/\/+$/, '') : 'https://v12sonicstream.com';

export const createResetToken = (user: { id: string; password?: string | null }) =>
  jwt.sign({ sub: user.id }, resetKey(user.password), { expiresIn: '1h', audience: 'password-reset', algorithm: 'HS256' });

async function sendResetEmail(user: { id: string; email: string; password?: string | null }) {
  const link = `${siteBase()}/reset-password?token=${encodeURIComponent(createResetToken(user))}`;
  await sendEmail(user.email, 'Reset your SonicStream password', `
    <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:0 auto;background:#0b0f1a;color:#e5e7eb;border-radius:16px;padding:28px">
      <h1 style="font-size:22px;color:#fff;margin:0 0 12px">Choose a new password</h1>
      <p style="color:#9ca3af;line-height:1.6">Use the button below to set your SonicStream password. The link works once and expires in one hour.</p>
      <a href="${link}" style="display:inline-block;margin:18px 0;background:#10b981;color:#06251b;font-weight:800;text-decoration:none;padding:14px 22px;border-radius:12px">Set my password</a>
      <p style="color:#6b7280;font-size:12px;line-height:1.6">Or paste this link into your browser:<br>${link}</p>
      <p style="color:#6b7280;font-size:12px">If you didn't ask for this, ignore this email. Your password has not changed.</p>
    </div>`);
}

/* ── POST /api/auth/forgot-password ─────────────────────────────────────── */
router.post('/forgot-password', async (req, res) => {
  const mail = String(req.body?.email || '').trim().toLowerCase();
  const user = mail ? await get<any>('SELECT id, email, password FROM users WHERE LOWER(email) = ?', [mail]) : undefined;
  if (user && await mayEmailReset(mail)) sendResetEmail(user).catch((e: any) => console.error('[reset-password] send failed:', e?.message));
  // Same answer either way, so this cannot be used to find out who has an account.
  res.json({ success: true });
});

/* ── POST /api/auth/reset-password ──────────────────────────────────────── */
router.post('/reset-password', async (req, res) => {
  const { token, password } = req.body || {};
  if (!password || String(password).length < 8) throw new AppError('Password must be at least 8 characters', 400);
  const badLink = () => new AppError('This link has expired or was already used. Request a new one.', 400);

  const claimed: any = jwt.decode(String(token || ''));
  const user = typeof claimed?.sub === 'string' ? await get<any>('SELECT * FROM users WHERE id = ?', [claimed.sub]) : undefined;
  if (!user) throw badLink();
  try { jwt.verify(String(token), resetKey(user.password), { audience: 'password-reset', algorithms: ['HS256'] }); } catch { throw badLink(); }

  // Opening the emailed link also proves they own the address. Every login from before now stops working, so someone who
  // got into the account is put out of it by the reset.
  await run('UPDATE users SET password = ?, email_verified = 1, email_verify_token = NULL, sessions_valid_after = ? WHERE id = ?',
    [await hashPassword(String(password)), Math.floor(Date.now() / 1000), user.id]);
  res.json({ ...issueTokens(user.id, user.email), user: publicUser({ ...user, emailVerified: 1 }) });
});

/** Credit whoever's referral link this person joined through. Never blocks a sign-up. */
async function recordReferral(code: unknown, newUserId: string) {
  const clean = String(code || '').trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,30}$/.test(clean)) return;
  await transaction(async (tx: any) => {
    const affiliate = await tx.get('SELECT id AS "id", tenantId AS "tenantId", userId AS "userId" FROM affiliates WHERE code = ?', [clean]);
    if (!affiliate || affiliate.userId === newUserId) return;
    const r = await tx.run(
      `INSERT INTO referrals (id, tenantId, affiliateId, referredUserId, status, subscriptionTier)
       VALUES (?, ?, ?, ?, 'active', 'free') ON CONFLICT (id) DO NOTHING`,
      [`ref_${newUserId}`, affiliate.tenantId || 'default', affiliate.id, newUserId]
    );
    if (r.changes) await tx.run('UPDATE affiliates SET referralCount = COALESCE(referralCount, 0) + 1 WHERE id = ?', [affiliate.id]);
  });
}

/* ── POST /api/auth/register ───────────────────────────────────────────── */
router.post('/register', async (req, res) => {
  const { email, password, name, userType, ref } = req.body || {};
  const mail = String(email || '').trim().toLowerCase();
  if (!mail || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) throw new AppError('A valid email is required', 400);
  if (!password || String(password).length < 8) throw new AppError('Password must be at least 8 characters', 400);

  const existing = await get<any>('SELECT id, email, password FROM users WHERE LOWER(email) = ?', [mail]);
  if (existing && existing.password) throw new AppError('An account with this email already exists — log in instead', 409);

  if (existing) {
    // An old account with no password. Setting one here would hand it to anyone who knows the address,
    // so the owner has to come through their inbox.
    if (await mayEmailReset(mail)) sendResetEmail(existing).catch((e: any) => console.error('[reset-password] send failed:', e?.message));
    throw new AppError('This email already has an account. We sent you a link to set your password.', 409);
  }

  const hash = await hashPassword(String(password));
  const displayName = String(name || mail.split('@')[0]).slice(0, 80);
  const safeType = ['creator', 'artist', 'organizer', 'business', 'church', 'venue'].includes(userType) ? userType : 'creator';

  const verifyToken = crypto.randomUUID().replace(/-/g, '');
  const uid = 'u_' + crypto.randomUUID().replace(/-/g, '');
  await run(
    `INSERT INTO users (id, email, name, password, user_type, is_pro, subscription_tier, email_verified, email_verify_token, onboarded)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [uid, mail, displayName, hash, safeType, false, 'free', false, verifyToken, 0]
  );
  // The account is saved already: a seat that cannot be claimed must not fail the sign-up.
  const founder = await claimFounderSeat(uid).catch((e: any) => { console.error('[founders]', e?.message); return false; });
  await recordReferral(ref, uid).catch((e: any) => console.error('[referral] not recorded:', e?.message));
  // Non-blocking: send a confirm-your-email link. Registration returns success
  // regardless of SMTP state, so a mail hiccup never blocks signup or purchase.
  sendVerificationEmail(mail, displayName, verifyToken).catch((e: any) => console.error('[verify-email] send failed:', e?.message));
  notifyEcosystem('sonicstream.member.joined', { memberType: safeType, referred: !!ref });
  const user = await get<any>('SELECT * FROM users WHERE id = ?', [uid]);
  res.status(201).json({ ...issueTokens(uid, mail), user: publicUser(user), founder });
});

/* ── POST /api/auth/login ──────────────────────────────────────────────── */
router.post('/login', async (req, res) => {
  const { email, password } = req.body || {};
  const mail = String(email || '').trim().toLowerCase();
  if (!mail || !password) throw new AppError('Email and password are required', 400);

  if (await loginBlocked(mail, req.ip)) throw new AppError('Too many wrong passwords. Wait 15 minutes, or reset your password.', 429);
  const user = await get<any>('SELECT * FROM users WHERE LOWER(email) = ?', [mail]);
  // An unknown address costs the same work as a wrong password, so the time taken does not show who has an account.
  const ok = await verifyPassword(String(password), user?.password || await noSuchUserHash);
  if (!ok || !user?.password) {
    await loginFailed(mail, req.ip);
    throw new AppError('Invalid email or password', 401);
  }
  await loginSucceeded(mail, req.ip);

  res.json({ ...issueTokens(user.id, mail), user: publicUser(user) });
});

/* ── POST /api/auth/refresh ────────────────────────────────────────────── */
router.post('/refresh', async (req, res) => {
  const { refreshToken } = req.body || {};
  if (!refreshToken) throw new AppError('refreshToken required', 400);
  const refused = () => new AppError('Invalid or expired refresh token', 401);
  let payload: JWTPayload;
  try { payload = JWTService.verifyToken(String(refreshToken)); } catch { throw refused(); }
  // Refresh tokens issued before 2027 were marked 'access' and are told apart by their 30-day life. The 7-day access
  // token is not accepted: a stolen one could otherwise be renewed for ever.
  const legacyRefresh = payload.type === 'access' && Number(payload.exp) - Number(payload.iat) > 8 * 86400;
  if (payload.type !== 'refresh' && !legacyRefresh) throw refused();
  const user = await get<any>('SELECT * FROM users WHERE id = ?', [payload.uid]);
  if (!sessionIsLive(payload, user)) throw refused();
  res.json(issueTokens(user.id, user.email));
});

/* ── GET /api/auth/me ──────────────────────────────────────────────────── */
router.get('/me', authenticateToken, async (req: AuthRequest, res) => {
  const user = await get<any>('SELECT * FROM users WHERE id = ?', [req.user?.id]);
  if (!user) throw new AppError('User not found', 404);
  res.json(publicUser(user));
});

/* ── POST /api/auth/verify-email — consumes a token from the emailed link ── */
router.post('/verify-email', async (req, res) => {
  const token = String(req.body?.token || '').trim();
  if (!token) throw new AppError('Verification token is required', 400);
  const u = await get<any>('SELECT id FROM users WHERE email_verify_token = ?', [token]);
  if (!u) throw new AppError('This verification link is invalid or has already been used.', 400);
  await run('UPDATE users SET email_verified = 1, email_verify_token = NULL WHERE id = ?', [u.id]);
  await promoteOwners();
  res.json({ success: true });
});

/* ── POST /api/auth/resend-verification — re-send the link to the logged-in user ── */
router.post('/resend-verification', authenticateToken, async (req: AuthRequest, res) => {
  const u = await get<any>('SELECT email, name, email_verified FROM users WHERE id = ?', [req.user?.id]);
  if (!u) throw new AppError('User not found', 404);
  if (u.emailVerified) return res.json({ success: true, alreadyVerified: true });
  const token = crypto.randomUUID().replace(/-/g, '');
  await run('UPDATE users SET email_verify_token = ? WHERE id = ?', [token, req.user?.id]);
  sendVerificationEmail(u.email, u.name, token).catch((e: any) => console.error('[verify-email] resend failed:', e?.message));
  res.json({ success: true });
});

export default router;
