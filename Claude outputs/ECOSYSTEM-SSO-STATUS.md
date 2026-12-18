# V12 Ecosystem SSO — rollout status & remaining actions
*Snapshot as of 2026-12-17*

## What's live (done)
- **Shared `JWT_SECRET` set on all 11 Tier-A apps** — a session token from any one
  verifies on every other. All deploys confirmed healthy.
- **RM PM** audience fix + `uid→sub` normalization merged & live.
- **Backend SSO trust layer is ecosystem-wide.**

## Per-app status

| App | Shared secret (backend) | Frontend reader (`consumeV12Sso`) | Pending git action |
|---|---|---|---|
| **SonicStream** | ✅ live (`JWT_SECRET`) | ✅ wired (`sonic_token`) | **Merge PR `ecosystem-reconcile`**, close old `ecosystem-connect`/`ecosystem-sso-aud` |
| **SonicWave** | ✅ live | ⏳ frontend is separate repo `sonicwave-frontend` | Merge `ecosystem-connect` (backend node); add reader in frontend repo |
| **V12 Apex Atlas** | ✅ live | ✅ wired (`v12_jwt_token`), uncommitted | Push `add-sso-reader`, merge |
| **CEOS** | ✅ live | ✅ wired (`ceos_token`), uncommitted on `fix-ceos-jwt-v4` | `git add/commit/push` (rides that branch), merge PR |
| **Sociofy** | ✅ live | ✅ wired (`sociofy_auth_token`), local clone has **no remote** | Route the 2-file change to `PapiSlimm/SOCIOFY` |
| **V12 OS** | ✅ live (`V12_JWT_SECRET`) | ⏳ separate repo | Apply drop-in (find key via grep) |
| **V12 Multimedia** | ✅ live | ⏳ separate repo | Apply drop-in |
| **RadiusIQ** | ✅ live | ⏳ separate repo | Apply drop-in |
| **Sonic Visual** | ✅ live | ⏳ separate repo | Apply drop-in |
| **R&B Grand** | ✅ live | ⏳ separate repo | Apply drop-in |
| **RM PM** | ✅ live (API; audience fix merged) | n/a (API gateway) | — |
| **Showcase Hub** (Tier B) | ⏳ `JWT_SECRET` staged (no deploy) | ⏳ separate repo | Apply dual-verify server patch + reader, then deploy |

## The git actions, in priority order
1. **SonicStream** — merge `ecosystem-reconcile` → lights up `/api/ecosystem` hub + "V12 Ecosystem" nav. *Highest impact.*
2. **CEOS** — `cd CEOS; git add src/v12-sso.ts src/main.tsx; git commit -m "ecosystem: consume ?v12_sso handoff token on load"; git push` → merge `fix-ceos-jwt-v4` (also carries the fail-closed security fix).
3. **Apex Atlas** — `cd "V12 APEX ATLAS"; git checkout -b add-sso-reader; git add src/v12-sso.ts src/main.tsx; git commit -m "ecosystem: consume ?v12_sso handoff token on load"; git push -u origin add-sso-reader` → merge.
4. **Sociofy** — route the reader change to `PapiSlimm/SOCIOFY` (local clone isn't connected to GitHub).
5. **SonicWave** — merge `ecosystem-connect`; add the reader in the `sonicwave-frontend` repo.
6. **Showcase Hub** — apply `SHOWCASEHUB-SSO-DROPIN.md` (dual-verify + reader); its deploy activates the already-staged secret.
7. **V12 OS / V12 Multimedia / RadiusIQ / Sonic Visual / R&B Grand** — apply `ECOSYSTEM-FRONTEND-SSO.md` drop-in in each repo (one module + one line; find each token key with the grep).

## Reference docs delivered
- `ECOSYSTEM-CONNECT.md` — the integration contract.
- `ECOSYSTEM-AUDIT.md` — full per-app auth audit.
- `ECOSYSTEM-FRONTEND-SSO.md` — the frontend reader + per-app keys + find-key grep.
- `SHOWCASEHUB-SSO-DROPIN.md` — Showcase Hub's Firebase dual-verify patch.

## Coordination note
Multiple agent sessions are editing these repos concurrently, which has caused
lost commits and git-lock errors. Landing one change at a time per repo — or giving
each session its own clone — will avoid the collisions.
