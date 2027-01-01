import { Request, Response, NextFunction } from 'express';
import { auth as firebaseAuth } from '../../firebase-admin.js';
import { get, run } from '../../db.js';
import { User } from '../../types.js';
import { JWTService, type JWTPayload } from './jwt.service.js';

export interface AuthRequest extends Request {
  user?: {
    id: string;
    email: string;
    userType?: string;
    roles?: string[];
    permissions?: string[];
    tenantId?: string;
    name?: string;
    isPro?: boolean;
    isVerified?: boolean;
    subscriptionTier?: string;
  };
}

// Map userTypes to roles and fine-grained permissions for RBAC
export function getRBACDetails(userType: string | undefined): { roles: string[]; permissions: string[] } {
  const normType = (userType || 'listener').toLowerCase();
  
  if (normType === 'admin') {
    return {
      roles: ['admin', 'artist', 'listener'],
      permissions: [
        'admin_manage',
        'payout_approve',
        'payout_reject',
        'manage_marketplace',
        'book_artist',
        'list_artist_availability',
        'create_event',
        'view_dashboard',
        'edit_profile',
        'use_ai_features'
      ]
    };
  }
  
  if (normType === 'artist') {
    return {
      roles: ['artist', 'listener'],
      permissions: [
        'payout_request',
        'list_artist_availability',
        'create_event',
        'view_dashboard',
        'edit_profile',
        'book_artist',
        'use_ai_features'
      ]
    };
  }
  
  // Default 'listener' / standard user
  return {
    roles: ['listener'],
    permissions: [
      'book_artist',
      'view_dashboard',
      'edit_profile'
    ]
  };
}

/**
 * Whether one of our own logins still counts. It stops counting when the account is gone, or when the password was
 * changed after the login was issued (users.sessions_valid_after, in seconds).
 */
export function sessionIsLive(payload: Pick<JWTPayload, 'iat'>, user: any): boolean {
  return !!user && !(Number(payload.iat ?? 0) < Number(user.sessionsValidAfter || 0));
}

async function verifyGoogleToken(idToken: string): Promise<{ uid: string; email: string }> {
  const response = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`);
  if (!response.ok) {
    // Google's tokeninfo endpoint validates the signature and expiry for us and
    // returns non-200 for an invalid/expired token.
    throw new Error('Invalid Google token');
  }
  const data = (await response.json()) as { sub?: string; email?: string; email_verified?: string | boolean; aud?: string };
  if (!data.sub) {
    throw new Error('Google token contains no sub');
  }

  // AUDIENCE VALIDATION: a Google ID token is only trustworthy for THIS app when
  // its `aud` matches one of our own OAuth client IDs. Without this check an ID
  // token minted for ANY other Google app could be replayed to log in here
  // (token confusion). Fail CLOSED: if no client ID is configured, reject Google
  // tokens rather than trust an unvalidated audience.
  const allowed = (process.env.GOOGLE_CLIENT_ID || process.env.GOOGLE_OAUTH_CLIENT_ID || process.env.VITE_GOOGLE_CLIENT_ID || '')
    .split(',').map(s => s.trim()).filter(Boolean);
  if (allowed.length === 0) {
    throw new Error('Google sign-in is not configured (GOOGLE_CLIENT_ID unset) — refusing to trust an unvalidated token audience');
  }
  if (!data.aud || !allowed.includes(data.aud)) {
    throw new Error('Google token audience mismatch');
  }

  // Only trust the email address if Google asserts it is verified.
  const emailVerified = data.email_verified === 'true' || data.email_verified === true;
  return { uid: `google:${data.sub}`, email: emailVerified ? (data.email || '') : '' };
}

async function verifySpotifyToken(accessToken: string): Promise<{ uid: string; email: string }> {
  const response = await fetch('https://api.spotify.com/v1/me', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) {
    throw new Error('Invalid Spotify token');
  }
  const data = (await response.json()) as { id: string; email?: string };
  if (!data.id) {
    throw new Error('Spotify token contains no id');
  }
  return { uid: `spotify:${data.id}`, email: data.email || '' };
}

export const authenticateToken = async (req: AuthRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return res.sendStatus(401);

  try {
    let decodedToken: { uid: string; email: string } | undefined;
    let ours: JWTPayload | undefined;

    // Support Google and Spotify OAuth2 token prefix or raw checks
    if (token.startsWith('google:')) {
      decodedToken = await verifyGoogleToken(token.slice(7));
    } else if (token.startsWith('spotify:')) {
      decodedToken = await verifySpotifyToken(token.slice(8));
    } else {
      // 2026-10-07 FIX: our own JWTs are checked FIRST (local signature verify,
      // no network). The old order gated on token.length > 50 and sent every
      // long token to Firebase — which made the platform's own JWT logins
      // impossible and left auth dead when the Firebase project was suspended.
      // Strategy 1: Platform JWT (SONIC AUTH — /api/auth login/register)
      try {
        ours = JWTService.verifyToken(token);
        decodedToken = { uid: ours.uid, email: ours.email };
      } catch { /* not one of ours — fall through */ }
      if (ours?.type === 'refresh') return res.sendStatus(401); // only good for /api/auth/refresh

      if (!decodedToken) {
        // Strategy 2: Firebase Auth (legacy browser sessions)
        try {
          const firebaseUser = await firebaseAuth.verifyIdToken(token);
          decodedToken = { uid: firebaseUser.uid, email: firebaseUser.email || '' };
        } catch (fbErr) {
          // Strategy 3: direct Google OAuth2 access token
          try {
            decodedToken = await verifyGoogleToken(token);
          } catch {
            throw fbErr;
          }
        }
      }
    }
    
    if (!decodedToken) throw new Error('No identity could be established from the token');
    const identity = decodedToken;

    // Auto-sync user to local DB if they don't exist. This must NEVER turn a
    // valid token into a 403 - wrap it so a DB hiccup degrades gracefully.
    let user: User | undefined;
    try {
      user = await get<User>('SELECT * FROM users WHERE id = ?', [identity.uid]);
      // Our own login for an account that is gone, or from before a password change. It must never recreate the account.
      if (ours && !sessionIsLive(ours, user)) return res.sendStatus(401);
      if (!user) {
        const emailName = (identity.email || '').split('@')[0] || ('User ' + identity.uid.slice(0, 5));
        await run(
          `INSERT INTO users (id, email, name, user_type, is_pro, subscription_tier, email_verified)
           VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
          [identity.uid, identity.email || '', emailName, 'creator', false, 'free', true]
        );
        user = await get<User>('SELECT * FROM users WHERE id = ?', [identity.uid]);
      }
    } catch (syncErr: any) {
      console.error('[auth] local user-sync failed (token still valid, proceeding):', syncErr?.message);
    }

    const { roles, permissions } = getRBACDetails(user?.userType);

    req.user = {
      id: identity.uid,
      email: identity.email || '',
      userType: user?.userType,
      roles,
      permissions,
      tenantId: user?.tenantId,
      // Plan and profile, read by the tier gates. Missing here, every paying member was treated as free.
      name: user?.name,
      isPro: !!user?.isPro,
      isVerified: !!(user as any)?.isVerified,
      subscriptionTier: (user as any)?.subscriptionTier ?? 'free'
    };
    next();
  } catch (error) {
    console.error('Authentication failed:', error);
    return res.sendStatus(403);
  }
};

export const requirePermission = (requiredPermission: string) => {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user || !req.user.permissions || !req.user.permissions.includes(requiredPermission)) {
      return res.status(403).json({ error: `Forbidden: missing permission '${requiredPermission}'` });
    }
    next();
  };
};

export const requireArtist = async (req: AuthRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.sendStatus(401);
  
  const user = await get<User>('SELECT user_type FROM users WHERE id = ?', [req.user.id]);
  if (user?.userType !== 'artist' && user?.userType !== 'admin') {
    return res.status(403).json({ error: 'Artist account required' });
  }
  next();
};

export const requirePro = async (req: AuthRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.sendStatus(401);
  const user = await get<User>('SELECT is_pro FROM users WHERE id = ?', [req.user.id]);
  if (!user?.isPro) {
    return res.status(403).json({ error: 'Premium subscription required for this feature' });
  }
  next();
};

export const authenticateAdmin = async (req: AuthRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return res.sendStatus(401);

  try {
    // Our own signed logins first. This route was Firebase-only, and the app no longer signs anyone in with
    // Firebase, so no administrator could reach any admin page. Google/Spotify tokens are still never accepted.
    let decodedToken: { uid: string; email?: string } | undefined;
    let ours: JWTPayload | undefined;
    try {
      ours = JWTService.verifyToken(token);
      if (ours?.uid) decodedToken = { uid: ours.uid, email: ours.email };
    } catch { /* not one of ours */ }
    if (ours?.type === 'refresh') return res.sendStatus(401);
    decodedToken ??= await firebaseAuth.verifyIdToken(token);

    // The role always comes from the database, never from the token.
    const user = await get<User>('SELECT * FROM users WHERE id = ?', [decodedToken.uid]);
    if (ours && !sessionIsLive(ours, user)) return res.sendStatus(401);
    if (user?.userType !== 'admin') {
      return res.status(403).json({ error: 'Admin access required' });
    }
    
    const { roles, permissions } = getRBACDetails(user?.userType);

    req.user = {
      id: decodedToken.uid,
      email: decodedToken.email || '',
      userType: user?.userType,
      roles,
      permissions,
      tenantId: user?.tenantId
    };
    next();
  } catch (error) {
    console.error('Admin token verification failed:', error);
    return res.sendStatus(403);
  }
};

