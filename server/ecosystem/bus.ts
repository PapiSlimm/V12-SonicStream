/**
 * The service-token bus — now the protocol's implementation, not a copy of it.
 *
 * WHAT CHANGED AND WHY
 * --------------------
 * This file used to hand-roll HS256 token minting and verification. It was
 * careful work — timing-safe compare, audience isolation, short TTLs — and it
 * was a second implementation of something `@v12/ledger-protocol` already
 * ships as `tokens.ts`. Two implementations of one wire format drift, and the
 * copy was missing four checks the original has:
 *
 *   - the issuer is never checked against the registry, so a token could claim
 *     `iss` of an app that does not exist;
 *   - no maximum TTL, so a caller could mint a token valid for a year;
 *   - no clock skew allowance, so a verifier one second fast rejects valid
 *     tokens;
 *   - no replay hook, so a captured token is reusable until it expires.
 *
 * THE ONE THAT MATTERS
 * --------------------
 * The copy would HMAC-sign anything. SonicStream is granted five PRIVILEGED
 * scopes — `ledger:submit`, `ledger:read`, `release:request`,
 * `intelligence:execute`, `intelligence:approve` — and the shared secret is
 * held by every app on the bus. A token carrying any of those, signed with
 * that secret, proves nothing about who issued it: every holder can forge
 * every other holder.
 *
 * That is D3, and the protocol enforces it on BOTH sides. `mintHmacToken`
 * refuses to sign a privileged scope at all; `verifyServiceToken` refuses to
 * honour one that arrives HMAC-signed, whatever it claims and whoever minted
 * it.
 *
 * THIS MIGRATION IS DELIBERATELY NON-BREAKING
 * -------------------------------------------
 * HS256 is still accepted for non-privileged traffic — `ping`, `user:handoff`,
 * `data:read` — which is everything the bus carries today. So the other end of
 * the bus does not have to change on the same deploy, which matters because
 * the counterpart lives in a different repository. What changes is that
 * privileged scopes become impossible to forge rather than silently forgeable.
 *
 * Note that `user:handoff` is NOT privileged by the ecosystem's own policy, so
 * SSO continuing over HMAC is a decision already taken, not an oversight here.
 *
 * ED25519, WHEN THERE IS A KEY
 * ----------------------------
 * Set `V12_SIGNING_KEY` (PKCS8 PEM) and `V12_SIGNING_KID` and this app signs
 * asymmetrically, which is the only way it can ever exercise the five
 * privileged scopes it holds. Peers' public keys come from
 * `V12_PEER_PUBLIC_KEYS`, a JSON map of `{ "<app>": { "<kid>": "<PEM>" } }`.
 * Absent a key, nothing breaks and privileged scopes simply stay refused —
 * which is the correct state for an app that cannot prove who it is.
 */

import {
  mintHmacToken,
  mintSignedToken,
  verifyServiceToken as verifyWithProtocol,
  loadSigningKey,
  StaticKeyDirectory,
  EcosystemAuthError,
  type ServiceClaims as ProtocolServiceClaims,
  type SigningKey,
  type KeyDirectory,
} from '@v12/ledger-protocol';

export { EcosystemAuthError };
export type ServiceClaims = ProtocolServiceClaims;

/**
 * Error codes that mean "we do not believe you" rather than "we know who you
 * are and the answer is no".
 *
 * The distinction is not cosmetic. Answering 403 to a token signed with
 * `alg: none` confirms to whoever sent it that the issuer they guessed is a
 * real app. These stay 401.
 */
export const UNAUTHENTICATED_CODES: ReadonlySet<string> = new Set([
  'MALFORMED',
  'BAD_SIGNATURE',
  'UNKNOWN_ISSUER',
  'NO_KEY',
]);

/** 401 for "we do not believe you", 403 for "we do, and no". */
export function httpStatusFor(code: string): 401 | 403 {
  return UNAUTHENTICATED_CODES.has(code) ? 401 : 403;
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

let signingKey: SigningKey | null | undefined;

/** This app's Ed25519 signing key, if one is configured. Resolved once. */
export function selfSigningKey(env: NodeJS.ProcessEnv = process.env): SigningKey | null {
  if (signingKey !== undefined) return signingKey;
  const pem = env.V12_SIGNING_KEY;
  const kid = env.V12_SIGNING_KID;
  const app = env.V12_APP_ID ?? 'sonicstream';
  if (!pem || !kid) {
    signingKey = null;
    return null;
  }
  try {
    signingKey = loadSigningKey(app, kid, pem);
  } catch {
    // A malformed key is NOT a reason to silently fall back to HMAC: that
    // would turn a key-rotation typo into a quiet downgrade of every
    // privileged call. Privileged scopes stay refused instead.
    signingKey = null;
  }
  return signingKey;
}

let peerKeys: KeyDirectory | undefined;

/** Peers' published public keys, for verifying Ed25519 tokens. */
export function peerKeyDirectory(env: NodeJS.ProcessEnv = process.env): KeyDirectory {
  if (peerKeys) return peerKeys;
  const dir = new StaticKeyDirectory();
  const raw = env.V12_PEER_PUBLIC_KEYS;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Record<string, Record<string, string>>;
      for (const [app, byKid] of Object.entries(parsed)) {
        for (const [kid, pem] of Object.entries(byKid)) dir.add(app, kid, pem);
      }
    } catch {
      // An unparseable directory leaves it empty, so Ed25519 tokens are
      // refused with NO_KEY rather than accepted unverified.
    }
  }
  peerKeys = dir;
  return dir;
}

/** Test seam. */
export function resetKeyCaches(): void {
  signingKey = undefined;
  peerKeys = undefined;
}

// ---------------------------------------------------------------------------
// Mint / verify — same signatures the call sites already use
// ---------------------------------------------------------------------------

/**
 * Mint a service token. Ed25519 when this app has a key, HMAC otherwise.
 *
 * A privileged scope without a key throws `WEAK_ALGORITHM` from the protocol
 * rather than producing a forgeable token. That refusal is the feature.
 */
export function signServiceToken(
  secret: string,
  claims: { iss: string; aud: string; scope: string[]; data?: Record<string, unknown> },
  opts: { ttlSeconds?: number; now?: number } = {},
): string {
  const key = selfSigningKey();
  return key
    ? mintSignedToken(key, claims, opts)
    : mintHmacToken(secret, claims, opts);
}

/** Verify an inbound token. Accepts HS256 for ordinary scopes, Ed25519 always. */
export function verifyServiceToken(
  secret: string,
  token: string,
  expected: { aud: string; scope?: string; now?: number; isReplay?: (jti: string) => boolean },
): ServiceClaims {
  return verifyWithProtocol(token, {
    aud: expected.aud,
    scope: expected.scope,
    now: expected.now,
    hmacSecret: secret,
    keys: peerKeyDirectory(),
    isReplay: expected.isReplay,
  });
}

/** Outbound helper: call a peer's ecosystem endpoint with a scoped token. */
export async function callPeer(args: {
  secret: string;
  selfId: string;
  peerId: string;
  peerBaseUrl: string;
  path: string;
  scope?: string[];
  data?: Record<string, unknown>;
  fetchImpl?: typeof fetch;
}): Promise<{ status: number; body: any }> {
  const token = signServiceToken(args.secret, {
    iss: args.selfId,
    aud: args.peerId,
    scope: args.scope ?? ['ping'],
    data: args.data,
  });
  const f = args.fetchImpl ?? fetch;
  const res = await f(`${args.peerBaseUrl.replace(/\/$/, '')}${args.path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-v12-service-token': token },
    body: JSON.stringify({}),
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}
