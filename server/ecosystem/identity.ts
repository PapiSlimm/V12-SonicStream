/**
 * Who this application is, and what the ecosystem says it may do.
 *
 * WHAT LEVEL 1 IS, AND WHAT IT IS NOT
 * -----------------------------------
 * This is the first half of joining the ecosystem: the application now imports
 * the real registry instead of describing itself. It is NOT yet identity in
 * the cryptographic sense — there is no keypair here, nothing is signed, and
 * nothing this module returns proves anything to another application. That is
 * Level 2, and it is what replaces the shared HMAC secret the bus currently
 * signs service tokens with.
 *
 * What Level 1 buys on its own is that a disagreement between this application
 * and the registry becomes a BOOT FAILURE rather than a mystery in production
 * six weeks later. SonicVisual shipped 66,000 lines and a credit ledger while
 * absent from the registry entirely; every token it might have minted would
 * have been rejected ecosystem-wide as an unknown issuer, and nothing anywhere
 * would have said why. This is the check that would have caught it on the
 * first boot.
 *
 * WHY IT IS FATAL
 * ---------------
 * The same reasoning as `assertRatified()` in Apex. An application that starts
 * with an identity the ecosystem does not recognise, or believing it holds
 * authority it was never granted, does not fail at boot — it fails at the
 * first call that needed the authority, which is both later and somewhere
 * else. A refusal at boot is read by whoever deployed it, in the context of
 * the thing they just changed.
 *
 * NO I/O
 * ------
 * The registry is a compile-time constant and this module reads the
 * environment. There is no network call, so there is no "the registry was
 * unreachable so we carried on" path — which is the shape identity checks
 * usually fail in.
 */

import { APP_REGISTRY, SCOPE_GRANTS, type AppId } from '@v12/ledger-protocol';

/** The app id this service runs as, unless the environment overrides it. */
export const DEFAULT_APP_ID = 'sonicstream';

/**
 * The scopes this application actually exercises today.
 *
 * Deliberately a short list of things that exist as routes rather than the
 * eleven the registry grants. The assertion runs in one direction — every
 * scope named here must be granted — so naming a scope the app does not use
 * buys nothing and naming one it does use catches a real misconfiguration.
 *
 * Add to this list when a feature starts needing an authority, and the boot
 * check becomes the review of whether the ecosystem agrees.
 */
export const REQUIRED_SCOPES = [
  'ping',            // /api/ecosystem/ping
  'user:handoff',    // /api/ecosystem/handoff — SSO into and out of the suite
  'data:read',       // /api/ecosystem/status, /apps, /entitlements
  'release:request', // publication to the public feed — §13.3(1)
] as const;

export interface Identity {
  appId: AppId;
  name: string;
  status: 'live' | 'reserved';
  /** Everything the registry grants, whether used or not. */
  granted: readonly string[];
  /** Granted and not declared in REQUIRED_SCOPES. */
  unused: readonly string[];
}

export type IdentityFailure = 'unknown_app' | 'reserved_app' | 'ungranted_scope';

export class IdentityError extends Error {
  readonly code: IdentityFailure;
  /** What a person does about it. A refusal without a path is an obstacle. */
  readonly humanPath: string;

  constructor(message: string, code: IdentityFailure, humanPath: string) {
    super(message);
    this.name = 'IdentityError';
    this.code = code;
    this.humanPath = humanPath;
  }
}

/**
 * Resolve and check this application's identity. Throws rather than returning
 * a verdict: there is no useful thing for a caller to do with a refusal except
 * stop, and returning one invites a caller that logs it and carries on.
 */
export function assertIdentity(env: Record<string, string | undefined> = process.env): Identity {
  const appId = (env.V12_APP_ID ?? DEFAULT_APP_ID).trim();

  const descriptor = (APP_REGISTRY as Record<string, { name: string; status: string } | undefined>)[appId];
  if (!descriptor) {
    throw new IdentityError(
      `V12_APP_ID "${appId}" is not in the ecosystem registry. An application the registry cannot ` +
        'name holds no scopes, and every token it mints is rejected elsewhere as an unknown issuer.',
      'unknown_app',
      'Register it in packages/protocol (identity.ts, scopes.ts, topology.ts), publish a new ' +
        'protocol release, and install it here. Do not change V12_APP_ID to something that happens ' +
        'to resolve.',
    );
  }

  if (descriptor.status !== 'live') {
    throw new IdentityError(
      `"${appId}" is registered as ${descriptor.status}, which means it holds no keypair and mints ` +
        'no tokens. A reserved application is named, not admitted.',
      'reserved_app',
      `Promote it to status "live" in the registry when it is genuinely ready — that is the ` +
        'reviewed one-word change the reserved state exists to force.',
    );
  }

  const granted = (SCOPE_GRANTS as Record<string, readonly string[] | undefined>)[appId] ?? [];
  const missing = REQUIRED_SCOPES.filter((s) => !granted.includes(s));
  if (missing.length > 0) {
    throw new IdentityError(
      `"${appId}" needs ${missing.join(', ')} and the registry does not grant ${missing.length === 1 ? 'it' : 'them'}. ` +
        'The application and the ecosystem disagree about what it may do.',
      'ungranted_scope',
      'Either the feature that needs this scope should not exist here, or the registry should grant ' +
        'it — both are decisions, and neither is made by editing REQUIRED_SCOPES to match.',
    );
  }

  return {
    appId: appId as AppId,
    name: descriptor.name,
    status: descriptor.status as 'live' | 'reserved',
    granted,
    // Not an error. Reported because an application granted far more than it
    // uses is a standing invitation, and nobody looks at a grant list unless
    // something puts it in front of them.
    unused: granted.filter((s) => !(REQUIRED_SCOPES as readonly string[]).includes(s)),
  };
}

/** The boot line. One line when healthy, and it names the over-grant. */
export function describeIdentityAtBoot(id: Identity): string {
  const head = `[ecosystem] ${id.name} — app id "${id.appId}", ${id.status}, ${REQUIRED_SCOPES.length}/${id.granted.length} granted scopes in use.`;
  if (id.unused.length === 0) return head;
  return (
    `${head} Granted and unused: ${id.unused.join(', ')}. Authority nothing exercises is authority ` +
    'nobody is watching — drop it from the grant or use it.'
  );
}
