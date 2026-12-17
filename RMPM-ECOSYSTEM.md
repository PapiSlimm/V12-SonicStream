# SonicStream in the V12 ecosystem

SonicStream had **no** R.M.P.M wiring at all before this. Not a misconfigured
base URL, not a wrong key — no intake, no routes, nothing. R.M.P.M's calls
reached a 404 for months and the ecosystem health check reported SonicStream
as degraded the whole time.

`server/v12-rmpm-intake.ts` is the vendored contract, copied unmodified from
R.M.P.M's `ecosystem/v12-rmpm-intake.ts`. It is mounted in `server.ts`
immediately after the Stripe and Bandcamp webhooks and **before**
`express.json()`, because it verifies a signature over the raw body.

## What it accepts

All POST, all signed. R.M.P.M signs a body on every call.

| Path | Purpose |
|---|---|
| `/api/health` | reachability; every R.M.P.M client calls it first |
| `/api/identity/federate` | Article IX §9.5 — a handoff token for an assertion |
| `/api/marketable/ingest` | Article XIV §14.11 — marketable product data |
| `/api/commission/ack` | Article XIV §14.6 — accept, or refuse and say why |
| `/api/commission/deliver` | the finished result, with its reach figure |

## Configuration

Set **one** environment variable on SonicStream:

    V12_RMPM_WEBHOOK_SECRET=<the shared secret>

It must be the **same string** as `SONICSTREAM_SIGNING_SECRET` in R.M.P.M, and
in R.M.P.M `SONICSTREAM_BASE_URL` must end in `/api`.

**The secret must be at least 32 characters.** Shorter values are discarded as
if unset — `secretsFor` filters on length — and the endpoint then answers 401
with `no shared secret for "rmpm"` in the log. A short secret and no secret
look identical from outside, and only one of them is fixed by setting one.

## Verified before this was committed

Compiled with the project's own `tsc` (`--noEmit`, exit 0), then stood up on a
real Express server and exercised:

| Case | Result |
|---|---|
| correctly signed `/api/health` | **200**, `{"ok":true,"app":"sonicstream",...}` |
| same nonce replayed | 401 — replayed nonce |
| forged signature | 401 — signature refused |
| v1-only signature | 401 — downgrade refused |
| unrelated `/api/*` route | **200**, body untouched |

That last row is the one that mattered most. The intake mounts at `/api`, in
front of every existing SonicStream route, and the question is whether it
swallows them. It does not: the raw parser is attached per route rather than
with `router.use()`, so anything that is not one of the five operations falls
straight through with its body unread.

## Two things deliberately chosen

`allowedSenders: ['rmpm']` — the default is "any sender holding a shared
secret", which is wider than this application needs.

`requireV2: ['rmpm']` — R.M.P.M sends a v2 signature and a v1 signature side
by side so unmigrated peers keep working. The adoption ratchet cannot refuse a
downgrade on a peer's *first* call, because nothing is on file yet. Naming
R.M.P.M here closes that from the first request. If these endpoints ever
answer 401 against a signature that looks correct, this is the first line to
relax — and it is written down here so that relaxing it is a decision rather
than a guess.

## Still per-process

The nonce store and the adoption register default to in-process maps. With
more than one worker a nonce claimed on one is unclaimed on the others, so a
replay succeeds on every worker that has not seen it. Back both with Redis
before SonicStream runs more than one instance; the contract takes injected
stores for exactly this.
