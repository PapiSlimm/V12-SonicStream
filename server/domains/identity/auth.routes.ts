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
import { run, get } from '../../db.js';
import { AppError } from '../../middleware/error.js';
import { JWTService } from './jwt.service.js';
import { authenticateToken, AuthRequest } from './auth.js';
import { config } from '../../config.js';
import { sendEmail } from '../social/notification.service.js';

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

const issueTokens = (uid: string, email: string) => ({
  token: JWTService.generateToken({ uid, email, type: 'access' }, '7d'),
  refreshToken: JWTService.generateToken({ uid, email, type: 'access' }, '30d'),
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

/* ── POST /api/auth/register ───────────────────────────────────────────── */
router.post('/register', async (req, res) => {
  const { email, password, name, userType } = req.body || {};
  const mail = String(email || '').trim().toLowerCase();
  if (!mail || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) throw new AppError('A valid email is required', 400);
  if (!password || String(password).length < 8) throw new AppError('Password must be at least 8 characters', 400);

  const existing = await get<any>('SELECT id, password FROM users WHERE LOWER(email) = ?', [mail]);
  if (existing && existing.password) throw new AppError('An account with this email already exists — log in instead', 409);

  const hash = await hashPassword(String(password));
  const displayName = String(name || mail.split('@')[0]).slice(0, 80);
  const safeType = ['creator', 'artist', 'business', 'venue'].includes(userType) ? userType : 'creator';

  const verifyToken = crypto.randomUUID().replace(/-/g, '');
  let uid: string;
  if (existing) {
    // Account pre-created by an old Firebase sync — claim it by setting a password.
    uid = existing.id;
    await run('UPDATE users SET password = ?, name = COALESCE(name, ?), email_verified = 0, email_verify_token = ? WHERE id = ?', [hash, displayName, verifyToken, uid]);
  } else {
    uid = 'u_' + crypto.randomUUID().replace(/-/g, '');
    await run(
      `INSERT INTO users (id, email, name, password, user_type, is_pro, subscription_tier, email_verified, email_verify_token, onboarded)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [uid, mail, displayName, hash, safeType, false, 'free', false, verifyToken, 0]
    );
  }
  // Non-blocking: send a confirm-your-email link. Registration returns success
  // regardless of SMTP state, so a mail hiccup never blocks signup or purchase.
  sendVerificationEmail(mail, displayName, verifyToken).catch((e: any) => console.error('[verify-email] send failed:', e?.message));
  const user = await get<any>('SELECT * FROM users WHERE id = ?', [uid]);
  res.status(201).json({ ...issueTokens(uid, mail), user: publicUser(user) });
});

/* ── POST /api/auth/login ──────────────────────────────────────────────── */
router.post('/login', async (req, res) => {
  const { email, password } = req.body || {};
  const mail = String(email || '').trim().toLowerCase();
  if (!mail || !password) throw new AppError('Email and password are required', 400);

  const user = await get<any>('SELECT * FROM users WHERE LOWER(email) = ?', [mail]);
  if (!user || !user.password) throw new AppError('Invalid email or password', 401);
  const ok = await verifyPassword(String(password), user.password);
  if (!ok) throw new AppError('Invalid email or password', 401);

  res.json({ ...issueTokens(user.id, mail), user: publicUser(user) });
});

/* ── POST /api/auth/refresh ────────────────────────────────────────────── */
router.post('/refresh', async (req, res) => {
  const { refreshToken } = req.body || {};
  if (!refreshToken) throw new AppError('refreshToken required', 400);
  try {
    const payload = JWTService.verifyToken(String(refreshToken));
    res.json(issueTokens(payload.uid, payload.email));
  } catch {
    throw new AppError('Invalid or expired refresh token', 401);
  }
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
