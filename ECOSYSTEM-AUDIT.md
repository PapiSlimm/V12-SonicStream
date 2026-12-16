# V12 Ecosystem — Full Auth & SSO Audit

**Date:** 2026-12-16 · **Method:** code-level review of the repos reachable on this
machine (SonicStream, SonicWave, DataVist, Apex Atlas, CEOS, Sociofy, RM PM) +
Render environment-variable inspection for every other deployed service.

## Headline

The ecosystem is **overwhelmingly Tier A** — eleven user-facing apps all run
**HS256 self-hosted JWT** auth. That means the single-sign-on layer is **one shared
`JWT_SECRET` away from working across all of them.** There is no need to rebuild
auth anywhere. A handful of per-app caveats (below) are the only real work.

Two separate integration layers already coexist and should stay separate:
- **Identity / SSO** (what Ecosystem Connect adds): shared-secret JWT, SonicStream
  is the authority.
- **Event relay / messaging** (already present): the signed `v12-feed` bus +
  **ORION PRIME as the relay hub** (per Sociofy's `ecosystem/contract.ts`, which
  sets `HUB_SERVICE = "orion-prime"`).

---

## Tier A — self-hosted JWT (SSO-ready with a shared secret)

| App | Secret env | Notes |
|---|---|---|
| **SonicStream** | `JWT_SECRET` | ✅ Reference authority. `{uid,email,type}`. Already on Claude (not Gemini). |
| **SonicWave** | `JWT_SECRET` | ✅ Ecosystem node wired this session. Pure `jwt.verify`, no DB lookup. |
| **V12 Multimedia** (ckbx) | `JWT_SECRET` | Umbrella app. **Hosts all bundle Stripe prices** (Ignite→Dominion) + central bus node. |
| **V12 Apex Atlas** | `JWT_SECRET` | `jwt.sign(claims, …, 12h)`. Claims = `SessionClaims`. |
| **CEOS** | `JWT_SECRET` | ⚠️ **Hardcoded fallback secret in source** (`"ceos-…-v12"`) — forgeable tokens if env unset. Claim = `{id}`. |
| **Sociofy** | `JWT_SECRET` | No fallback (good). Also has Firebase deps. Owns the mature `ecosystem/contract.ts`. |
| **RM PM** | `jwt_secret` (PyJWT) | ⚠️ Verifies `audience="rmpm-api-gateway"` → **rejects tokens with no `aud`.** HS256. |
| **V12 OS** | `V12_JWT_SECRET` | ⚠️ **Different env name** — set *this* to the shared secret. Has `V12_REFRESH_SECRET` too. |
| **Sonic Visual** | `JWT_SECRET` | Straightforward self-JWT. |
| **RadiusIQ** | `JWT_SECRET` | Self-JWT **and** a heavy signed-bus peer (`V12_EVENT_PEERS`, webhook secrets). |
| **R&B Grand** | `JWT_SECRET` | Booking app, self-JWT + SMTP + Stripe. |

**To connect any Tier-A app:** set its JWT secret to the one canonical shared value,
then add the frontend `consumeV12Sso()` reader (see `ECOSYSTEM-CONNECT.md §4b`).

---

## Tier B — Firebase (needs a shared-secret fallback to join SSO)

| App | Signal | Action |
|---|---|---|
| **Showcase Hub** | `FIREBASE_SERVICE_ACCOUNT` | Add the `verifyAnyToken` fallback (`ECOSYSTEM-CONNECT.md §4a`) so platform JWTs verify alongside Firebase, then treat as Tier A. |

*(Sociofy also carries Firebase deps but has its own JWT, so it's counted Tier A.)*

---

## Tier C — service / authority / broker (NO user SSO — already bus-connected)

| App | Auth model | Role |
|---|---|---|
| **DataVist** | Zero-trust Shield + signed HMAC bus + admin TOTP | Intelligence authority. No user accounts. |
| **ORION PRIME** | `ORION_ADMIN_TOKEN` | **Relay hub + marketplace broker.** Note `ORION_ECOSYSTEM_CONNECT_CENTS` — already has an Ecosystem-Connect price concept. Local repo folder is **empty** (code only in its own deploy). |
| **BST Agent** | `BST_APPROVAL_PIN` + `BST_VAULT_KEY` + `ECOSYSTEM_SECRET` | Trading agent; connects to Apex/DataVist/Orion. |
| **Nexion** | `API_KEY` + `BILLING_SIGNING_SECRET` | Service/API (GitHub, billing signing). |
| **NRG-OS** | Python `SECRET_KEY` + `BETA_ADMIN_KEY` | Ops/orchestration; links CEOS/DataVist/Sociofy/V12-Multimedia. |
| **v12-media** | `MEDIA_INGRESS_TOKEN` | Media backend for Sonic Design (10 GB disk). |
| **imperium-relay** | `RELAY_MAX_PEERS` | Game websocket relay. |

These are **correctly not** user-SSO targets. They already participate via the
signed service bus (`V12_*_WEBHOOK_SECRET`, `ECOSYSTEM_SECRET`). Leave their auth alone.

**Static frontends** (no server auth; inherit their backend's auth): Sonic Design
Studio, Imperium client, SonicWave frontend.

---

## The three caveats that need a decision

1. **One canonical `JWT_SECRET`.** Set the *same* value across all Tier-A apps —
   but note **V12 OS uses `V12_JWT_SECRET`**, a different key name. Changing any
   app's secret logs out its current sessions (plan a quiet window).
2. **RM PM audience.** RM PM only accepts tokens whose `aud = "rmpm-api-gateway"`.
   Either (a) have SonicStream's `/sso` add an `aud` claim per-target, or (b) relax
   RM PM to accept ecosystem tokens. Until then, SSO into RM PM will 401.
3. **CEOS hardcoded fallback secret.** Remove `"ceos-…-v12"` from source and make
   `JWT_SECRET` mandatory (fail-closed), like Sociofy/SonicStream already do.
   Right now anyone reading that repo can forge CEOS tokens if the env is unset.

## Bonus finding — the ecosystem is still mostly on Google Gemini

`GEMINI_API_KEY` is set on Orion, BST, Sonic Visual, NRG-OS, V12 Multimedia,
v12-media, Apex Atlas, DataVist. Only **SonicStream** was migrated to Claude. If the
goal is a Google-independent ecosystem (as done for SonicStream), that's the next
large initiative.

---

## Recommended rollout order

1. **Decide the canonical secret** and set it on SonicStream + SonicWave first
   (smallest blast radius), prove the handoff end-to-end.
2. Roll the same secret to Sonic Visual, R&B Grand, Apex Atlas (clean Tier A).
3. Fix the three caveats: CEOS fallback, RM PM audience, V12 OS key name.
4. Add the Firebase fallback to Showcase Hub.
5. Add `consumeV12Sso()` to each app's frontend as it comes online.
6. Keep Tier C on the signed bus; wire Orion's `ORION_ECOSYSTEM_CONNECT_CENTS`
   billing into the entitlements authority for paid per-app connections.

*Companion doc: `ECOSYSTEM-CONNECT.md` (the integration contract + drop-in code).*
