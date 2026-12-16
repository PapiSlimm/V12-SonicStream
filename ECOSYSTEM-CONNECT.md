# V12 Ecosystem Connect — Integration Blueprint

**One login, one ecosystem.** This document is the contract every V12 app follows
to behave as a single product: a user who signs into any V12 app can move to the
others without signing in again, and each app knows what that user is entitled to.

SonicStream is the **reference node** and the **entitlements authority**. It is
already implemented (see `server/routes/ecosystem.ts`). This blueprint tells you
exactly what each other app needs, and classifies every app by how it has to
connect.

---

## 1. How the SSO actually works (and why it's simple)

Every first-party V12 app that has user accounts signs its own session tokens as a
**HS256 JWT** with a secret. SonicStream signs `{ uid, email, type }` with
`JWT_SECRET`; SonicWave signs `{ uid, email }` with the same mechanism. HS256 is
symmetric: **any app holding the same secret can verify a token any other app
signed.**

So SSO needs only two things:

1. **One shared `JWT_SECRET`** set in every SSO app's environment.
2. Each app **auto-accepts** a valid token on arrival and (ideally) **auto-creates
   a local user row** the first time it sees a new `uid`, so user-scoped pages work.

The handoff itself:

```
User clicks "Open SonicWave" in SonicStream's /ecosystem hub
        │
        ▼
SonicStream  POST /api/ecosystem/sso { app: "sonicwave" }
        │  mints a 5-minute JWT { uid, email, type:"access" } signed with JWT_SECRET
        ▼
Browser opens  https://sonicwave.onrender.com/?v12_sso=<token>
        │
        ▼
SonicWave frontend reads ?v12_sso, stores it as its auth token, cleans the URL
        │
        ▼
SonicWave API verifies the token with ITS JWT_SECRET (same value) → req.user set
        │  (first time: auto-create the users row for this uid)
        ▼
User is signed in. No password, no second login.
```

No central auth server, no network call between apps to verify a token — the shared
secret does it locally.

---

## 2. The one operational decision you must make

**Pick a single canonical `JWT_SECRET` and set it in every SSO app.**

- Today each app likely has its *own* `JWT_SECRET`. Until they match, a token from
  one app is rejected by another.
- **Changing an app's `JWT_SECRET` logs out everyone currently signed into that app**
  (their existing tokens no longer verify) and invalidates any token that app issued.
  This is a one-time, planned migration, best done in a low-traffic window.
- Recommended: generate one strong secret, treat SonicStream's as canonical (or mint
  a fresh one), and set the **same value** as `JWT_SECRET` in each SSO app's Render
  environment. Never commit it; set it only in Render's encrypted env.

Do this once, and every Tier-A app below is instantly connected.

---

## 3. App classification — not every app connects the same way

| Tier | Auth model | How it joins the ecosystem | Apps |
|---|---|---|---|
| **A** | Self-hosted HS256 JWT | Shared `JWT_SECRET` → SSO works. Add frontend handoff reader (+ auto-provision). | **SonicStream** (reference ✓), **SonicWave** (ready ✓) |
| **B** | Firebase / Google / other login | Add a shared-secret JWT verify path alongside existing auth, then same as Tier A. | Apps still on Firebase (audit each) |
| **C** | No user login — service/authority | Connects at the **signed service-bus** layer (HMAC `V12_SERVICE_SECRETS`), NOT user SSO. Already connected. | **DataVist** (authority ✓), feed/intake peers |

**Why DataVist is Tier C:** DataVist is the V12 intelligence authority. It has no
end-user accounts — it runs a zero-trust Shield, signed service-to-service HMAC
(`V12_SERVICE_SECRETS`, `verifyOpts`), and admin TOTP/MFA. There is nothing to
"single-sign-on" into. It already participates in the ecosystem through signed
service calls and the `/api/ecosystem/feed` intake. **Do not add user-JWT SSO to
DataVist** — it would be meaningless and would weaken its security posture. In the
SonicStream hub, DataVist is an app you *open*; it gates access with its own
Shield/MFA.

---

## 4. The drop-in for a Tier-A / Tier-B app

### 4a. Server — accept the shared-secret token

A Tier-A app (like SonicWave) already does this if it verifies with
`jwt.verify(token, JWT_SECRET)`. The only gap is **auto-provisioning** a new user so
user-scoped routes don't 404. Add this where the user is first resolved:

```ts
// On a verified token whose uid has no local row yet:
async function ensureUser(uid: string, email: string | undefined, db) {
  await db.query(
    `INSERT INTO users (id, email, display_name, created_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (id) DO NOTHING`,
    [uid, email ?? '', (email ?? '').split('@')[0] || ('user_' + uid.slice(0, 6))]
  );
}
```

(SonicStream's `authenticateToken` already does exactly this — see
`server/domains/identity/auth.ts`, the "Auto-sync user to local DB" block.)

A Tier-B app (Firebase) adds the shared-secret path as a *fallback* so both token
types work — verify the platform JWT first (local, no network), fall back to Firebase:

```ts
export function verifyAnyToken(secret: string, firebaseAuth) {
  return async (token: string) => {
    try {
      const p = jwt.verify(token, secret) as { uid: string; email?: string };
      if (p?.uid) return { uid: p.uid, email: p.email };
    } catch { /* not a platform token — try Firebase */ }
    const fb = await firebaseAuth.verifyIdToken(token);
    return { uid: fb.uid, email: fb.email };
  };
}
```

### 4b. Frontend — read the handoff token on load

Add once, at app bootstrap (before the app reads its stored token):

```ts
// v12-sso.ts — run this at the very start of app startup.
export function consumeV12Sso(TOKEN_KEY = 'auth_token') {
  try {
    const url = new URL(window.location.href);
    const t = url.searchParams.get('v12_sso');
    if (t) {
      localStorage.setItem(TOKEN_KEY, t);   // store where THIS app reads its token
      url.searchParams.delete('v12_sso');
      window.history.replaceState({}, '', url.toString()); // clean the URL
    }
  } catch { /* storage/URL unavailable — ignore */ }
}
```

Set `TOKEN_KEY` to whatever that app uses (SonicStream uses `sonic_token`; set
others to their own key). SonicWave's frontend lives in a **separate repo**
(`sonicwave-frontend`); add `consumeV12Sso('<sonicwave token key>')` there.

### 4c. (Optional) Expose the symmetric surface

Each node can expose the read-only ecosystem endpoints so it's discoverable and can
confirm a handoff. SonicWave now does (`server/.../ecosystem/v12-ecosystem.ts`):

- `GET /api/ecosystem/apps` — the shared app registry.
- `GET /api/ecosystem/whoami` — verify a Bearer token with the shared secret.

---

## 5. The authority endpoints (SonicStream — already live)

| Endpoint | Auth | Returns |
|---|---|---|
| `GET /api/ecosystem/apps` | public | The V12 app registry |
| `GET /api/ecosystem/entitlements` | user | Which apps this user can open, their tier, admin flag |
| `POST /api/ecosystem/sso` | user | A 5-min handoff token + open URL for an entitled app |
| `POST /api/ecosystem/connect` | admin | Grant a user access to an app |
| `POST /api/ecosystem/disconnect` | admin | Revoke it |

Any app can call `GET /api/ecosystem/entitlements` (with the user's shared token) to
gate features by plan. Entitlement is currently: admin → all; the app you're in →
granted; everything else → from `ecosystem_connections`. Paid "Ecosystem Connect"
($49/mo per app) and bundle-granted connections are Phase 2 — wire the Stripe
webhook to insert `ecosystem_connections` rows.

---

## 6. Current status

| App | Tier | SSO status | Action needed |
|---|---|---|---|
| SonicStream | A | ✅ Reference authority live | none |
| SonicWave | A | ✅ Code ready (registry + whoami wired) | set shared `JWT_SECRET`; add `consumeV12Sso` to `sonicwave-frontend` |
| DataVist | C | ✅ Connected via signed service bus | none (do not add user SSO) |
| Sonic Visual, Sonic Design, Sociofy, Nexion, CEOS, Orion, V12 OS, Apex Atlas, NRG-OS, BST Agent, Imperium, RadiusIQ, R&B Grand, Showcase Hub | A/B/C — audit | ⏳ not yet audited | per app: confirm auth model, then apply §4 (A/B) or confirm service-bus (C) |

**V12 WEB is intentionally excluded** — it is not an app or website.

---

## 7. Rollout order

1. **Decide + set the canonical `JWT_SECRET`** across SonicStream + SonicWave (§2).
2. Add `consumeV12Sso` to `sonicwave-frontend`. Test: open SonicWave from the
   SonicStream hub → you arrive signed in.
3. Audit the next app (confirm Tier A/B/C), apply §4, repeat.
4. Phase 2: wire the Stripe "Ecosystem Connect" webhook to populate
   `ecosystem_connections`, turning the hub into a real per-app billing surface.

---

*Reference implementation: `server/routes/ecosystem.ts` (SonicStream),
`src/ecosystem/v12-ecosystem.ts` (SonicWave).*
